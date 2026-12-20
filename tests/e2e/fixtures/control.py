"""Offline binaries for the registered-RPC journey. No host command delegation."""
import json
import os
from pathlib import Path
import sys

home = Path(os.environ['HOME'])
program = Path(sys.argv[0])
args = sys.argv[1:]
kit = program.name == 'orbi_control.py'
argv = ['python3', *sys.orig_argv[1:]] if kit else [str(program) if program.name == 'orbi' else program.name, *args]
with (home / 'calls').open('a') as log:
    print(json.dumps(argv), file=log)
print('CONTROL_STDERR', file=sys.stderr)
repo = 'Acme/new'
config = str(home / 'new.toml')
private = dict(path='/home/private', pid=987654321, token='CONTROL_TOKEN')


def reply(data):
    print(json.dumps(data))
    sys.exit(0)


if kit:
    action = args[0]
    if args[:2] == ['update', 'all']:
        reply(dict(action=action, status='complete', deployments=[dict(config=config, repo=repo, status='updated', **private)]))
    if action == 'health':
        reply(dict(action=action, state='ok', data=dict(doctor=dict(state='ok'), prerequisites={}, host_load=dict(state='ok'), **private)))
    if action == 'prune':
        reply(dict(action=action, dry_run='--apply' not in args, worktrees=[], removed=['/tmp/unit'],
                   candidates=[dict(prefix='orbi-old', reason='repo_missing', **private)]))
    if action == 'start' and '--pi-model' in args:
        (home / '.config/systemd/user/orbi-new@.service').touch()
    status = {'start': 'started', 'stop': 'stopped', 'update': 'updated', 'set': 'applied'}[action]
    reply(dict(action=action, status=status, preparation=dict(target=config), **private))
elif program.name == 'systemctl':
    verb = args[1]
    if verb == 'list-units':
        if '--all' in args:
            for unit in sorted((home / '.config/systemd/user').glob('orbi-*@.service')):
                print(unit.name.replace('@.', '@1.'), 'loaded active running')
    elif verb == 'list-unit-files':
        if '--state=enabled' in args:
            print('orbi-new-insights@1.timer enabled')
    elif verb == 'show':
        name = args[2].split('@')[0][5:]
        print(f'Environment=ORBI_CONFIG={home}/{name}.toml')
    elif verb not in ['disable', 'daemon-reload', 'reset-failed']:
        sys.exit(1)
elif program.name == 'git' and args[2:] == ['remote', 'get-url', 'origin']:
    print('https://github.com/Acme/new.git')
elif program.name == 'gh' and args[:2] == ['repo', 'clone']:
    (home / 'git/new/.git').mkdir(parents=True)
elif program.name == 'gh' and args[0] == 'api':
    if args[1] == 'user':
        reply(dict(login='octo', **private))
    if args[1] == 'rate_limit':
        budget = dict(remaining=50, limit=100, reset=1766140920)
        reply(dict(resources=dict(core=budget, graphql=budget)))
    row = dict(full_name=repo, permissions=dict(push=True))
    if args[1].startswith('user/repos?'):
        reply([row])
    if args[1] == 'repos/' + repo:
        reply(row)
    if '/milestones?' in args[1]:
        reply([dict(title='Next release')])
    if args[1] == '--method' and args[2] in ['POST', 'DELETE', 'PATCH']:
        reply(dict(number=42, **private))
    if args[1] == '--hostname':
        scene = json.loads((home / 'scene').read_text())
        print('HTTP/2 200 OK\nContent-Type: application/json\n')
        if args[-1].endswith('/issues/42'):
            reply(scene['issue'])
        if '/comments?' in args[-1]:
            reply(scene['comments'])
        if '/pulls?' in args[-1]:
            reply([])
    sys.exit(1)
elif program.name == 'orbi':
    if args == ['--version']:
        print('orbi 0.7.93')
    elif args[0] == 'config':
        reply(dict(version=1, config=config, repositories=[dict(repo=repo, keys={}, policy=dict(state='absent'))]))
    elif args[0] == 'explain':
        scene = json.loads((home / 'scene').read_text())
        reply(dict(version=3, repo=repo, issue=scene['issue'], claim=None, attempts=[],
                   resume=dict(state='running', reasons=scene['reasons'], keep=dict(pr_url=None, worktree=True))))
    elif args[0] == 'suggest':
        reply(dict(version=1, repo=repo, base_sha='abc', session_dir='/tmp/private', suggestions=[
            dict(kind='existing', issue=42, title='Tags', why='Missing search', code='tags.ts', body=None)]))
    elif args[0] in ['amend', 'split', 'fix-base']:
        path = home / 'scene'
        scene = json.loads(path.read_text())
        if args[0] == 'amend':
            scene['issue']['body'] = '## Acceptance\n- Find tags\n\n<!-- orbi:acceptance:v1 -->'
        else:
            verb = args[0].replace('-', '_')
            receipt = ('-' if verb == 'split' else 'created') + f' #43 Tags\n\n<!-- orbi-{verb}-command comment=cli -->'
            scene['comments'].append(dict(scene['comments'][0], id=2, body=receipt))
        path.write_text(json.dumps(scene))
    elif args[:2] == ['notify', 'test']:
        reply(private)
    elif args[:2] == ['milestone', 'set']:
        reply(private)
    else:
        sys.exit(1)
else:
    sys.exit(1)
