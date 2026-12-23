import { createHash } from 'node:crypto';
import type { PluginHandlerContext } from '@getpaseo/plugin/server';
import type { Sessions as SessionList, StartResult, StartSession } from '../shared/sessions';
import type { ConfigRepository, ValidatedDeployment } from './config';

type Paseo = PluginHandlerContext['paseo'];
type Choice = { key: string; label: string; provider: string; thinking?: string };

export class Sessions {
  private readonly starting = new Map<string, Promise<StartResult>>();
  constructor(private readonly config: Pick<ConfigRepository, 'resolve' | 'catalog'>) {}

  async list(id: string, paseo: Paseo): Promise<SessionList> {
    const { sessions, choices } = await this.read(this.config.resolve(id), paseo);
    return {
      sessions: sessions.slice(0, 20).map(({ id: agentId, title, provider, model, status, updatedAt, labels }) => ({
        agentId, title, provider, model, status, updatedAt,
        issue: /^[1-9]\d{0,14}$/.test(labels['orbi.issue'] ?? '') ? Number(labels['orbi.issue']) : null,
      })),
      choices: choices.map(({ key, label }) => ({ key, label })),
    };
  }

  // Two taps must not open two paid sessions.
  start(input: StartSession, paseo: Paseo): Promise<StartResult> {
    const key = JSON.stringify([input.deploymentId, input.choiceKey, input.purpose, input.issue]);
    let flight = this.starting.get(key);
    if (!flight) {
      flight = this.create(input, paseo).catch((): StartResult => ({ refused: 'failed' })).finally(() => this.starting.delete(key));
      this.starting.set(key, flight);
    }
    return flight;
  }

  private async read(deployment: ValidatedDeployment, paseo: Paseo) {
    // The host's own message can name local paths.
    const { entries } = await paseo.agents.list({ sort: [{ key: 'updated_at', direction: 'desc' }], page: { limit: 200 } })
      .catch(() => { throw new Error('sessions_unavailable'); });
    const agents = entries.map(({ agent }) => agent).filter(agent => !agent.archivedAt);
    const inCheckout = (agent: typeof agents[number]) => agent.cwd === deployment.repoDir;
    const sessions = agents.filter(agent => inCheckout(agent) || agent.labels['orbi.deployment'] === deployment.id);
    const choices = new Map<string, Choice>();
    const add = (provider: string, thinking?: string | null) => {
      const key = createHash('sha256').update(JSON.stringify([provider, thinking ?? null])).digest('hex').slice(0, 16);
      choices.set(key, { key, provider, label: thinking ? `${provider} · ${thinking}` : provider, ...(thinking && { thinking }) });
    };
    for (const { provider, model, thinkingOptionId } of [...agents.filter(inCheckout), ...agents.filter(agent => !inCheckout(agent))]) {
      if (model && choices.size < 5) add(`${provider}/${model}`, thinkingOptionId);
    }
    const own = deployment.pi && `pi/${deployment.pi.provider}/${deployment.pi.model}`;
    if (own && ![...choices.values()].some(choice => choice.provider === own)) {
      const available = await paseo.providers.listAvailable().catch(() => null);
      if (available?.providers.some(({ provider, available }) => provider === 'pi' && available)) add(own);
    }
    return { sessions, choices: [...choices.values()] };
  }

  private async create({ deploymentId, choiceKey, purpose, issue }: StartSession, paseo: Paseo): Promise<StartResult> {
    if (purpose === 'unblock' && !issue) return { refused: 'issue_required' };
    const deployment = this.config.resolve(deploymentId);
    const choice = (await this.read(deployment, paseo)).choices.find(({ key }) => key === choiceKey);
    if (!choice) return { refused: 'choice_unavailable' };
    const { repo, repoDir } = deployment;
    // Only identifiers go in a prompt: other people can write issue titles and comments.
    const brief = purpose === 'unblock' ? { title: `Unblock #${issue}`, prompt: `Help me unblock issue #${issue} in ${repo}: https://github.com/${repo}/issues/${issue}
Read the issue, Orbi's comments and any linked pull request first. Explain the cause and propose the smallest fix. Ask me before you change code, labels or comments. An Orbi worker may be using its own worktree under .worktrees; do not edit it.` }
      : purpose === 'plan' ? { title: 'Plan issues', prompt: `Help me plan new GitHub issues for Orbi in ${repo}. Read the repository and its open issues first, then ask me what I want to achieve. Show me the drafts before you create anything.` }
      : { title: this.config.catalog().entries.find(({ id }) => id === deploymentId)?.label ?? repo };
    const workspace = await paseo.workspaces.open(repoDir);
    const agent = await workspace.agents.create({
      config: { provider: choice.provider, ...(choice.thinking && { thinkingOptionId: choice.thinking }) }, ...brief,
      labels: { 'orbi.deployment': deploymentId, ...(issue && { 'orbi.issue': String(issue) }) },
    });
    return { agentId: agent.id };
  }
}
