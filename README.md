<h1 align="center">MikroMan</h1>

<p align="center">
  <strong>Run all your MikroTik gear from one web page, on your own server.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.3.0_beta_1-blue" alt="Version" />
  <img src="https://img.shields.io/badge/license-AGPLv3-blue" alt="License" />
  <a href="https://mikroman.io/"><img src="https://img.shields.io/badge/website-mikroman.io-1f8fff" alt="Website" /></a>
  <a href="https://2gt-media-group-llc.github.io/mikrotik-manager/"><img src="https://img.shields.io/badge/docs-read%20them-2ea44f" alt="Documentation" /></a>
</p>

<p align="center">
  <img src=".github/images/Dashboard.png" alt="The MikroMan dashboard" width="100%" />
</p>

MikroTik hardware is great, but managing it has always been a challenge. MikroMan, known until 1.2 as MikroTik Manager, was built to make managing your gear easier, safer, and more user-friendly. From the start, we've focused on giving you one place to run your routers, switches and access points, like you'd get from the other big network brands.

It's free, it's open source, and it runs in Docker on your own hardware. It works with RouterOS 6
and 7.

**[Install it](#install)** · **[Visit mikroman.io](https://mikroman.io/)** · **[Read the docs](https://2gt-media-group-llc.github.io/mikrotik-manager/)** · **[Ask a question](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions)**

## What makes it different

RouterOS applies every command the moment you send it. Get a VLAN or a firewall rule wrong and you can
cut off the connection you're using, and then someone has to drive out there with a laptop.

So before a risky change, MikroMan has the device save its configuration and set a timer to put it
back. Then it makes the change and logs in again from scratch. If that works, the timer is
canceled. If it doesn't, the device restores itself and comes back on its own. That's **Change
Guard**.

It also checks many changes before sending them. If one looks like it would lock you out, it stops and
tells you why. [How it all works](https://2gt-media-group-llc.github.io/mikrotik-manager/latest/change-guard/)

## What you can do with it

- **Keep an eye on things.** Device health, clients, traffic, logs and a map of your network, with
  alerts by email, Slack, Discord, Telegram, ntfy or Gotify.
- **Change settings.** VLANs, switch ports, Wi-Fi, firewall rules, DHCP, DNS, WireGuard and more, with
  a chance to review most changes before they're sent.
- **Update RouterOS in stages.** Start with one device, then a few, then the rest. It takes a backup
  first and stops if something goes wrong.
- **Back up and compare.** Scheduled configuration backups, and a history of what changed and when.
- **Look after several sites.** Keep each customer or location separate, and choose who can see or
  change what.

That's the short list. The [docs](https://2gt-media-group-llc.github.io/mikrotik-manager/) cover the
rest.

<table>
  <tr>
    <td width="50%"><img src=".github/images/Topology.png" alt="A map of the network" /></td>
    <td width="50%"><img src=".github/images/Device%20Ports.png" alt="A switch's ports and traffic" /></td>
  </tr>
  <tr>
    <td width="50%"><img src=".github/images/Clients.png" alt="The list of connected clients" /></td>
    <td width="50%"><img src=".github/images/Device%20Overview.png" alt="One device's overview page" /></td>
  </tr>
</table>

## Install

You need [Docker](https://docs.docker.com/get-docker/) with Compose v2, and devices it can reach on the
RouterOS API (port 8728, or 8729 for API-SSL).

Download two files:

```bash
curl -O https://raw.githubusercontent.com/2GT-Media-Group-LLC/mikrotik-manager/main/docker-compose.ghcr.yml
curl -o .env https://raw.githubusercontent.com/2GT-Media-Group-LLC/mikrotik-manager/main/.env.example
```

Open `.env` and change `DB_PASSWORD`, `INFLUXDB_TOKEN` and `INFLUXDB_ADMIN_PASSWORD`, because the ones in
the file are public. If you'll open the page from another computer, also set `CORS_ORIGIN` to the address
you'll use, such as `https://manager.example.com`. Then start it:

```bash
docker compose -f docker-compose.ghcr.yml up -d
```

Go to `https://localhost`, or the address you set, and accept the certificate warning. Sign in with
`admin` / `admin`, choose a new password when it asks, and add your first device.

**To update:**

```bash
docker compose -f docker-compose.ghcr.yml pull && docker compose -f docker-compose.ghcr.yml up -d
```

You get the stable version by default. If you'd like to try new features early, or build it from source,
see [release channels](https://2gt-media-group-llc.github.io/mikrotik-manager/latest/configuration/#release-channels)
and [CONTRIBUTING.md](CONTRIBUTING.md).

## Getting involved

This project is what it is because of the people around the world who contribute to it. A lot of what's in here started with someone asking for it. If something's broken or missing,
[open an issue](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues). If you just want to talk
an idea through, use [Discussions](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions).
Want to write some code? Start with [CONTRIBUTING.md](CONTRIBUTING.md). For security problems, please
follow [SECURITY.md](SECURITY.md) instead of opening an issue.

MikroMan is free, with every feature. If you run it for your business and want quicker help, or just want to
support the project, see the [support plans](https://mikroman.io/support/).

## Built with AI

This project is designed and built with help from [Claude](https://claude.ai), Anthropic's AI:
code, tests and docs included. The world is changing, and we feel it's important to be upfront about how we build this project.

## License

[AGPLv3](LICENSE). Use it, change it and share it. If you run a modified version as a service for other
people, you have to share your changes with them too.

MikroMan isn't affiliated with or endorsed by MikroTik. MikroTik and RouterOS are trademarks of
SIA MikroTīkls. Test changes somewhere safe before you use them on a network people depend on.
