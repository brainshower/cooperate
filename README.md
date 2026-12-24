<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="resources/brand/readme-logo-dark.svg" />
    <img src="resources/brand/readme-logo-light.svg" alt="CoOperate" width="140" />
  </picture>
</p>

<p align="center">
  A desktop workspace where you and AI agents work side by side.
</p>

<p align="center">
  <a href="https://cooperate.work/">cooperate.work</a>
</p>

---

<p align="center">
  <img src="resources/assets/cooperate-screenshot.png" alt="A CoOperate workspace: a board of notes, an agent chat, a document and a web page on one canvas" width="900" />
</p>

CoOperate puts your agent chats, web pages, documents, boards and maps in one workspace. Arrange them on a canvas you can zoom across, or keep to plain tabs. The agent works in the same workspace you do: it reads what you have open, browses with you, and writes its results where you can see them.

## What you can do

- **Chat with the agent** about the work in front of you. It can read your files and pages, and you can see each thing it does.
- **Browse the web** in the workspace, alone or with the agent.
- **Write and review** documents, notes and slides.
- **Plan** on boards and **think** on maps.
- **Extend it:** ask the agent to build a small extension for a job you do often.
- **Work from any of your computers.** Keep a workspace on a server at home, and join it from your other computers.
- **Terminals and code editors** are there when you need them.

You bring your own model: sign in to a provider, or point CoOperate at a model server you run yourself that speaks the OpenAI API.

## Status

CoOperate is in early development. There are no downloadable releases yet.

- **macOS** (Apple silicon and Intel): build it yourself, as [CONTRIBUTING.md](CONTRIBUTING.md#build-a-mac-app-of-your-own) explains.
- **Linux:** builds, but hasn't been tried much.
- **Windows:** not yet.

## Getting help

See [SUPPORT.md](SUPPORT.md). To report a security problem, follow [SECURITY.md](SECURITY.md).

## Contributing

Contributions are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md); everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md). Changes are listed in the [CHANGELOG](CHANGELOG.md).

## Where CoOperate comes from

CoOperate is a permanent fork of [Cate](https://github.com/0-AI-UG/cate) by 0-AI UG, an infinite-canvas workspace for coding agents. It forked from Cate's 1.6.1-beta.1 release, commit [`22f753b`](https://github.com/0-AI-UG/cate/commit/22f753b3d6406f7abe5610f3427f97c1e74c7b72) (2026-08-13), and doesn't follow Cate's changes since. Thanks to the Cate team for the foundation.

CoOperate's built-in agent is built on [Pi](https://github.com/earendil-works/pi). It uses many other open-source projects, listed with their licenses in [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).

## License

CoOperate is licensed under the [Apache License 2.0](LICENSE). Code inherited from Cate remains under its MIT license, kept in [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).
