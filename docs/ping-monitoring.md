# Ping monitoring

MikroMan polls its managed devices and alerts when one goes offline. Ping monitoring (#708) does
the same, in a simple way, for what it doesn't manage: a server, a camera or an ISP modem you
added to the [topology map](topology.md#your-own-nodes), or a [client](clients.md) such as a
printer or a desk PC. MikroMan pings it, shows whether it answers, keeps its uptime, and alerts
when it stops.

It's off until you turn it on, one node or client at a time.

## Turning it on

- **A node on the map**: click the node, tick **Monitor with ping** and choose **Save**. The node
  needs an address: an IP address or a name.
- **A client**: open the client's page and tick **Monitor with ping** under **Ping Monitoring**.

| Setting | Default | Limits |
|---|---|---|
| **Ping every** | 1 minute | 30 seconds to 1 hour |
| **Offline after missed pings** | 3 | 1 to 10 |

With the defaults, something that stops answering is offline about three minutes later. MikroMan
monitors up to 200 nodes and clients at once.

Turning it on or off takes operator access to the site. An account limited to some sites can
have a node pinged when its address is an IP address in one of the site's own networks or on the
internet; for anything else, ask an administrator with access to every site.

## What the states mean

| State | Meaning |
|---|---|
| **Online** | It answered the last ping, or has missed fewer than the number you set |
| **Offline** | It doesn't answer ping |
| **Unknown** | MikroMan can't tell |

**Offline means "doesn't answer ping", and no more than that.** Windows and many firewalls drop
ping by default, and phones stop answering while they sleep. Something that has never answered
is shown as offline with a note saying so, and isn't alerted: allow ping (ICMP echo) on it, or
turn its monitoring off.

It's Unknown when:

- it hasn't been pinged yet, or has no address;
- another client has the client's last address now (see [Clients](#clients));
- something it's behind is down, its site isn't answering, or nothing answers MikroMan at all
  (see [Behind something that is down](#behind-something-that-is-down));
- MikroMan can't ping it from where it is (see [Where the ping comes from](#where-the-ping-comes-from));
- MikroMan itself wasn't running.

## Where you see it

- **On the map**, a monitored node has a colored dot, its state and how fast it answered. Click it
  for the rest. [Topology viewers](topology.md#topology-viewer-accounts) see the state only.
- **On the client's page**, in the **Ping Monitoring** card.
- **On the dashboard**, in a **Ping Monitoring** card that appears once something is monitored,
  with the offline ones first and each one's uptime over the last week.

The node and the client page also show the last answer, the latency, the uptime over a day, a week
and a month, and the history over 24 hours, 7 days or 30 days. Uptime is the time it answered out
of the time that is known: Unknown counts neither way.

## Clients

A client is followed by its MAC address, so a new DHCP lease doesn't matter: MikroMan pings the
address the client has now. Once another client has been given its old address, MikroMan stops
pinging that address rather than mistaking the other client for this one.

Monitoring belongs to the client in its site. A monitored client stays in the client list while
it's offline, however long that is.

Phones and laptops often have a private (random) MAC address per network, and some change it from
time to time. To MikroMan that's a new client.

## Alerts

Two [alert rules](alerting.md), both on by default:

| Event | When |
|---|---|
| `monitor_unreachable` | A monitored node or client stopped answering ping |
| `monitor_recovered` | It answers again, after an outage that was alerted |

They go to the channels for the node's or client's site. During a
[maintenance window](alerting.md#maintenance-windows) for the whole site, or while MikroMan is
rebooting the device it's connected to, the alert waits: if it still doesn't answer afterwards,
it's sent then.

## Behind something that is down

When a switch fails, everything plugged into it stops answering too. As with
[managed devices](alerting.md#devices-behind-one-thats-down), only the switch is alerted. MikroMan
checks, before it calls something offline:

- **for a client**, the switch, access point or router it was last seen on, and the devices above
  that one;
- **for a node**, the devices its hand-drawn links lead to, through other nodes too. So draw the
  link: a server linked to its switch isn't blamed when the switch is down. Linked to two
  devices, it's behind something only when both are down. With no link, it's the router on the
  node's network;
- whether the whole site went quiet, or nothing answers MikroMan any more.

In each of these it's Unknown, without an alert. When the device above is back, the count of
missed pings starts over.

## Where the ping comes from

From MikroMan itself, whenever it can. Two kinds of site are different:

- **A site behind a [jump host](jump-hosts.md)**: a ping can't go through one.
- **Two sites with the same network**, say 192.168.88.0/24 in both: MikroMan can reach one of them
  at most.

There, MikroMan asks a device of the site's own to send the ping, over the same API connection it
polls with: one with an address on that network, a router before a switch or access point. It also
asks that device when something never answered MikroMan itself, in case a firewall is in between. One
ping is all the device does; nothing in its configuration changes. MikroMan's account on it needs the
`test` policy for it, and the device needs its API on.

If something answers ping from your computer and MikroMan shows it as never having answered, check
that no Docker network on MikroMan's server uses the same range
(`docker network inspect $(docker network ls -q) | grep Subnet`). Docker often takes 172.17.0.0/16 to
172.31.0.0/16, and then the ping never leaves the server.

[Remote sites](remote-sites.md) are reached through their tunnel. To ping what is behind a remote
site's router, add its networks to the site; otherwise the router is asked.

!!! note "Podman and Kubernetes"
    MikroMan pings without special privileges, which Docker allows by default. Podman and some
    Kubernetes clusters don't: everything MikroMan would ping itself is then Unknown, with
    "MikroMan can't ping this address from here". Allow it with the sysctl
    `net.ipv4.ping_group_range = 0 2147483647` for the backend container or pod.

## What is stored

A row for each change of state, kept as long as **Outage history retention** (**Settings →
Data Retention**, 400 days by default), and the latency averaged over 15 minutes, kept for 35 days.
Not each ping. Turning monitoring off keeps the history; deleting the node deletes it.

The settings are part of [MikroMan's own backup](platform-backup.md); the history is in a full
backup only.

## API

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/monitors` | Everything monitored in the sites in view, with state, last answer, latency and uptime |
| `GET` | `/api/monitors/node/:id` | One map node, with its history. `range`: `24h` (default), `7d` or `30d` |
| `GET` | `/api/monitors/client/:mac` | One client, the same |
| `PUT` | `/api/monitors/node/:id`, `/api/monitors/client/:mac` | Turn on or off: `{"enabled": true, "interval_sec": 60, "fail_threshold": 3}` |

`check_type` is `icmp`, the only kind of check for now. The address can't be given in the request:
it's the node's own, or the client's current one.
