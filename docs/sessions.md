# Sessions

**Security & Access → Security → Sessions** lists connections from NetFlow, one row
per connection. It reads like the traffic log on a Palo Alto or Check Point firewall.
Each row shows:

- when the connection started and ended, and which router saw it
- the client and the server, with ports, the client's name when MikroMan knows it, and
  the addresses NAT changed
- protocol and application
- bytes and packets each way
- how it ended

It complements [Firewall logs](firewall-events.md). A firewall log line is one packet that a
logging rule matched, often a drop. A session is a whole connection the router saw, from the
first packet to the last, whether or not any rule logs it.

## Turning it on

Sessions build on [Traffic analytics](traffic.md), so the router has to export NetFlow to
MikroMan first. Then open **Connectivity → Network Services → NetFlow** and
turn on **Sessions** for each router you want recorded. MikroMan keeps more of
what the router already sends. Operators and admins can turn it on in their sites.

A busy router can make many sessions a second, so it starts off. Sessions are kept for **3
days** (`retention_sessions_days`, under **Settings → Data Retention**).

### How much disk it takes

A session takes about 450 bytes, so a network that makes 100 connections a second needs about 4 GB
for each day you keep, and one that makes 900 needs about 35 GB. **Settings → Data Retention →
Storage** shows how full the disk is and how big the session log has become.

The log is kept in one table per day, and a day is dropped whole once all of it is older than the
retention. So keeping fewer days gives the space back within the hour, and a session can stay up to a
day longer than the retention says. Days are UTC days. When sessions are kept for more than 31 days a
table holds a week, and for more than 180 days it holds 30 days.

To get all of the space back at once, an admin can press **Clear** next to **Session log**. That
deletes every recorded session, for all sites.
See [When the disk fills up](configuration.md#when-the-disk-fills-up).

### Updating from 1.2

Before 1.3 the whole log was one table. MikroMan changes it over by itself after the update, in the
background, while sessions are recorded and searched as usual. No session is copied or lost. It reads the
old table through once, which can take some minutes on a big one.

The old table stays whole until everything in it is past the retention, so with 3 days that's about 5
days after the update. Until then new sessions are added next to it, which can take as much space again.
MikroMan only starts when that fits:

- **On a disk without that much room**, and on a log over 1 GB when the database isn't on MikroMan's own
  disk (your own PostgreSQL server, or Kubernetes), the log stays one table and works as it did in 1.2.
  Press **Clear** once to change it over.
- **Settings → Data Retention → Storage** says how far it is, and when the old table goes.

To go back to 1.2, [restore a backup](platform-backup.md#going-back-after-an-update) into an empty
database. Don't start 1.2 on the database 1.3 has used: its cleanup would delete newer sessions along
with the old ones.

## How a session is put together

RouterOS sends each direction of a connection as its own flow record. A long connection also
gets a new pair every active timeout, which MikroMan sets to one minute. Sessions pairs
the two directions, adds each minute to the same row, and orients the row from client to
server:

- **Through NAT.** The record going out through masquerade carries the client's public address,
  and the record coming back carries the client. Both become one session, with the public
  address shown under the client as **NAT**. A port forward works the same way, with the
  address the client dialled shown under the server as **via**.
- **Client and server.** A known service port (443, 53, 22) marks the server, then a port under
  1024, then one below the ephemeral range. When ports don't settle it, the side that sent
  first is the client. A TCP SYN with no reply is always the client's.
- **Long connections.** A row appears about 10 seconds after the first minute's records arrive,
  and its end time, bytes and ending are updated each minute after that.

## How it ended

| Shown | Means |
|---|---|
| **Closed** | A TCP FIN: the connection closed normally |
| **Reset by client** / **Reset by server** | A TCP RST from that side |
| **No reply** | Traffic went one way only: nothing answered, or it was a broadcast |
| **Aged out** | It went quiet without a close: an idle timeout, or a long connection that is still open |

Hover over the ending to see the TCP flags each side sent.

## Filters

Address (matches the client, the server, or either NAT address, so a public address finds the
client behind masquerade), port, protocol, ending, device and time range. Set the ones you
want, then press **Search** or Enter: changing a filter doesn't run a search by itself, so a
long range with several filters runs once. Click any address in the table to search for it.

**Auto-refresh** runs the search again every 30 seconds while the first page shows. Turn it off
to look back through history without the list moving; the choice is remembered. A search that takes longer than 25
seconds is stopped and says so: narrow the time range, or add an address, port or device. On a
slow server, an admin can allow up to 120 seconds with **Settings → General → Session Search
Limit**. A proxy in front of MikroMan may have a shorter limit of its own. Leaving the page, or
searching for something else, stops a search that's still running.

The address boxes take a subnet too, such as `192.168.10.0/24` or `2001:db8::/32`: every
session with an address inside it at that end is listed, NAT addresses included.

**Custom range…** at the bottom of the time range list opens a start and an end. Leave the end
empty to list everything since the start. Sessions are kept for 3 days by default, so a range
further back than your retention finds nothing.

**Talking to** takes a second address: with both filled in, only the sessions between the two
are listed, whichever of them started the connection. A destination clicked under **Where it
goes** on a client's page opens Sessions this way, with the list's hours as the time range
(see [Traffic analytics](traffic.md#from-a-destination-to-its-sessions)). Clear either box, or
pick another range, to widen the list again.

## Pages

A search runs once. Its matches, up to 10,000, are kept for 15 minutes after you last used them,
so the next pages open at once, however long the search took
([#751](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/751)). When more match,
the total reads **10,000+**; pages past the 10,000th session still open, each with a search of
its own, so they take longer.

The pages show what the search found. A connection that came later isn't added, and nothing moves
from one page to the next, until the search runs again: press **Refresh** or **Search**. A
connection that was still open shows its latest times and byte counts. After 15 minutes unused,
the next page you open runs the search again by itself.

## Export to CSV

**Export CSV** downloads every session the search found, not just the page shown, with the same
filters and newest first. It stops at 10,000: to get older ones, narrow the search or end its time
range earlier. Anyone who can see the sessions can export them, for the same sites.

The file opens in Excel and other spreadsheets. Times are in UTC. Addresses, ports, NAT addresses,
names, bytes, packets, TCP flags and the ending each have a column. A name that starts with `=`,
`+`, `-` or `@` gets an apostrophe in front, so a spreadsheet shows it instead of running it as a
formula.

Scripts can get the same file from `GET /api/sessions/export`, with the filters of
`GET /api/sessions`. To page through a search there, send the `search` value from its first answer
back with the same filters and another `offset`; add `rerun=1` to run it again.

## Routers behind NAT

When NAT sits between the routers and MikroMan, every router's flows arrive from the
same address (see [Flows from unidentified exporters](traffic.md#flows-from-unidentified-exporters)).
MikroMan still tells them apart by when each one booted: every NetFlow packet carries
that time, and polling records it for each device. A router whose clock is off is matched by MikroMan's clock instead (#671). So each router's own **Sessions** switch
applies, and its traffic is also counted under its name on the NetFlow page.

Two routers that booted within 10 seconds of each other, after a power cut for instance, can't
be told apart. For those there is **Keep sessions from unidentified exporters**. Their
sessions show under the source address instead of a device name, and only with all sites
selected.

## Limits

- No rule. RouterOS doesn't tell NetFlow which firewall rule passed a connection, so sessions
  have no rule tag. Use [Firewall logs](firewall-events.md#which-rule-logged-it) for that.
- Sampling. With NetFlow sampling on, byte counts are a sample.
- Clocks. A router puts its own time on the flows it sends. When its clock is more than 2 minutes
  off from MikroMan's, as it can be on a router with no NTP and no battery clock,
  MikroMan uses its own clock for that router's sessions, and the NetFlow page shows the device's
  clock as behind or ahead. Set the router's clock (NTP) to get its own times back.
- Load. The collector writes at most 5,000 sessions every 5 seconds. Past that, sessions are
  counted as dropped on the NetFlow page rather than kept.
