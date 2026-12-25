# Country and AS lists

[← Documentation index](README.md)

**Security & Access → Security → Country & AS Lists** keeps address lists on your routers filled
with every address range of the countries or networks you choose (#594). Firewall rules then use
the list: allow a port only from your own country, say, or drop traffic from networks you never
want to hear from. RouterOS has no country matching of its own.

## How it works

The ranges come from the IP-to-ASN database MikroMan already uses to name traffic
([Traffic analytics](traffic.md)), refreshed weekly from iptoasn.com unless Local-Only Mode is on.
**The country is the one a network (AS) is registered in, not where each address is used.** For
most networks that's the same; for global ones (cloud providers, CDNs) it isn't. It's close, not a
geolocation database.

Choose **Countries**, or **Networks (AS numbers)** (look one up by name or number), and whether the
list holds IPv4, IPv6 or both. The dialog says how many entries that makes: neighbouring ranges are
merged and written as the fewest CIDRs, but a whole large country is still big (the Netherlands
around 18,000 entries, the United States over 100,000). A router keeps them in memory and in its
configuration, so a very large list belongs on a CCR or RB5009, not a small home router. More than
200,000 entries in one list is refused.

### Room on the router

Each entry takes about 100 bytes of the router's storage, so 10,000 entries need about 1 MB. The
notes are part of every entry: keep them short on a small router. Before writing, MikroMan reads
the router's free storage and memory (#715). If the list doesn't fit, nothing is written and the
device shows how much is free and how much the list needs. At least 512 KB of storage and 16 MB of
memory are always left free, because a router with full storage can't save any changes, not even
deletions.

A router with 16 MB of storage, such as a hAP ac², often has less than 1 MB free, which is room
for a list of a few thousand entries at most.

## Writing it

**Create and Sync** writes the list to each chosen device in the background, one entry at a time
over the API, and the page shows progress. About 50 entries a second: a small list is done at
once; a large country takes minutes the first time. After that only the difference is written:

- MikroMan's entries carry the comment `mtm-geo`, followed by the first line of the list's
  **Notes** when it has some: `mtm-geo: BG_SK` (from Stanley in Discussion #85). Changing the notes
  relabels the entries already on the router at the next sync. Entries in the same list added some
  other way are left alone, and not added twice.
- The list is synced again when the database is newer, and at least weekly. **Sync Now** does it at
  once, for the routers in view; a failed device shows why, with **Try again**.
- **Edit** changes countries, networks, family or devices: a device taken off has its entries
  removed. A list can go to routers in several sites: pick **All sites** at the top to see them
  all. With one site picked, editing changes only that site's routers and leaves the others as
  they are. A list can't be renamed; make a new one.
- **Delete** takes the entries off every device first, then forgets the list. With one site
  picked at the top, it takes the list off that site's routers only, and the list stays on the
  others' (#639); pick **All sites** to delete it everywhere.
- A device that's **offline** when you take it off a list, or delete the list, shows **Will be removed
  when it's back online**. MikroMan looks every five minutes and takes the entries off once it can
  reach the device. A list being deleted stays on the page until then. To keep the list on the
  device after all, tick it again under **Edit**.

The lists only hold addresses. Add the rule that uses one yourself, under **Firewall** on the
device: for example `chain=input src-address-list=!geo-allow dst-port=443 action=drop`.

## Not locking MikroMan out

Address lists don't cut anything off by themselves, but a rule using one can. The database only
has public ranges, so this matters only when MikroMan reaches the router from a public
address. Before writing, MikroMan checks the address it logs in from: if it's public, a
firewall rule uses the list, and the change would move that address into or out of the list,
nothing is written and the device shows why.
