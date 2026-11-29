# Beeper integration

DumbTalk uses the Beeper Client API for an existing Beeper Server. Beeper sign-in and bridge setup happen on the Beeper Server; this adapter does not create or link Beeper accounts from the CloudPhone screen.

## Scope

The initial integration shows Instagram conversations from Beeper in the shared DumbTalk inbox and supports reading, marking read, and sending text replies. The default network filter is Discord and Instagram. WhatsApp and Telegram are excluded to avoid duplicates. Google Messages is also excluded for now because its account may contain SMS as well as RCS. Snapchat is not listed in the current Beeper CLI network list; confirm it appears in `beeper bridges list` before adding it to `BEEPER_NETWORKS`. To add other networks, set `BEEPER_NETWORKS` to a comma-separated list of Beeper network names. Use `*` only if you want every network from Beeper, including networks already connected directly to DumbTalk.

## Configure Beeper

1. Install and authorize a Beeper Server on a Linux host. Beeper documents the headless server setup with `beeper setup --server --install`; add Instagram with `beeper accounts add`.
2. Make the Beeper Client API reachable from the DumbTalk container over a private connection. The API normally listens on `127.0.0.1:23373`, so a container cannot necessarily reach that loopback address. Keep port 23373 off the public internet; use a private Docker network or a restricted private tunnel/proxy.
3. Create an API access token using Beeper's authentication instructions. Do not put the token in the CloudPhone widget URL or browser code.
4. Set the following in the server's `.env` file and restrict it to the server owner (for example, `chmod 600 .env`):

```dotenv
BEEPER_API_URL=http://beeper-server:23373
BEEPER_ACCESS_TOKEN=replace-with-your-token
BEEPER_NETWORKS=Discord,Instagram,Snapchat
```

`BEEPER_API_URL` is an example for two containers on the same private Docker network. Use the private address that the DumbTalk container can actually reach.

## Build this fork

This feature branch uses a local image build. On the VPS, keep the existing DumbTalk checkout and its `./data` directory so linked sessions and messages remain available. If that checkout currently points at the upstream repository, switch its remote to your fork and check out the feature branch:

```sh
git remote set-url origin https://github.com/chivosweden-hash/dumbtalk.git
git fetch origin
git checkout feature/beeper-adapter
```

Then run:

```sh
docker compose up -d --build
```

DumbTalk keeps the Beeper token on the server and proxies only the supported chat operations through its authenticated widget API. Disabling Beeper from DumbTalk hides its chats there; it does not remove accounts from the Beeper Server.

## Beeper references

- [Beeper headless server and CLI](https://github.com/beeper/cli)
- [Beeper Desktop API](https://developers.beeper.com/desktop-api/)
- [API authentication](https://developers.beeper.com/desktop-api/auth/)
