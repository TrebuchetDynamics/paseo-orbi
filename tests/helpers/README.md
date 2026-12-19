# Deployment fixtures

`release.json.gz` and `installed.json.gz` are gzip-compressed JSON maps of finite relative paths to raw UTF-8 upstream file contents, not executable test modules. They were fetched from `https://raw.githubusercontent.com/orbi-build/orbi/<commit>/<path>` during implementation. Tests unpack them into isolated temporary directories and supply public labels from `v0765.json.gz` separately. The plugin never reads, imports or executes the Python source.

- release: `fbafd09fe49a20299e96565f100633bca61ae2af`, aggregate `ff662193032fc0caf59e2742a3892c31af90a6d66726f38b2ac2256cb663140e`
- installed: `1a8b2f9603f6258cb105293f238a8d3f775f3393`, aggregate `ae5bd552aef7e1689b7352d99794f6dc0a04e257cf3668cad08be9473b9d859d`

- v0748: `f405e1dc4ff938ab99ec0742cfd3459d45e26948`, aggregate `f7d966479d4121b3cebecc116dd723eb0d0c7e2198d535b460230d06e118678e`. `v0748.json.gz` uses the same format, built with `git cat-file blob <commit>:<path>` from the tagged v0.7.48 commit, not working-tree or deployment files.
- v0765: `a37c005cd2ff1657715ea11426ea1d8bbf9d09b2`, aggregate `d1410b7b18ef41b838f9a1ec4aba4d807c6c0a8a8f348f37a358e8bea887040d`. `v0765.json.gz` uses the same format and the same `git cat-file blob <commit>:<path>` source from the tagged v0.7.65 commit.

`host.ts` mocks only Paseo/RN modules. `environment.ts` supplies React Native's window-without-DOM host global before QueryClient initialization. QueryClient, configuration, read ports and RPC contracts themselves are not mocked.
