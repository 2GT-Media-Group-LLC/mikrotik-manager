# Shared address lists

[← Documentation index](README.md)

**Security & Access → Security → Shared Address Lists** keeps an address list in one place and
writes it to the routers you choose (#709): your trusted management addresses, say, or the DNS
servers your firewall rules allow. Change it here and every router on it follows. Lists you don't
share stay as they are, managed on each router's [Firewall tab](devices.md).

## Making one

Choose **New List**, then either type the entries, paste several at once (one per line, with an
optional comment after the address), or **start from a list a router already has**: choose the
router and the list, and **Copy** takes its entries, comments and which ones are off.

An entry is an address, a network such as `192.0.2.0/24`, a range, or a host name that each router
looks up itself. A list holds IPv4 or IPv6, up to 1,000 entries. Its name can't change
afterwards, because firewall rules use it by name.

**Review** reads the chosen routers and shows what each would get: the entries added, changed and
removed, and how many of its own are left alone. Nothing is written until **Save and Sync**.

## What happens on each router

- Entries that are missing are added. One that's already there gets the shared list's comment and
  on or off state, and is part of the shared list from then on.
- An entry you take off the shared list comes off the routers.
- **Other entries under the same name are left alone**, unless you tick **Make the routers match
  this list exactly**, which removes them.
- Dynamic entries, which firewall rules, timeouts and host names make, are never touched.

The list only holds addresses. Add the firewall rule that uses it yourself, on each router.

## Keeping in step

| Status | Meaning |
|---|---|
| In sync | The router has the list. Hover for when it was last checked |
| Waiting | It's written next, or once the router is back online |
| Changed on the router | Somebody changed the list there. MikroMan looks once an hour and doesn't put it back by itself: choose **Sync** for that |
| An error in red | The write failed and is tried again every few minutes, or was refused (below) and waits for you |

Each write runs under [Change Guard](change-guard.md): the router saves a restore point first and
puts itself back if MikroMan can't reach it afterwards. If a change is predicted to cut MikroMan
off, for example by removing its own address from the list your management rule uses, that router is
skipped and says so.

## Taking routers off, and deleting

A router you take off a list keeps the entries it has, now as its own. Tick the box in the dialog
to remove them instead. Deleting a shared list also leaves the routers' entries in place, so no
firewall rule loses its addresses by surprise.

## Sites

An operator can add their own sites' routers to a list or take them off. Changing the entries needs
write access to every router the list is on. An account limited to some sites sees only the lists
its routers are on.
