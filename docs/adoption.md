# Adopting devices

Two quite different things are called "adding a device", and the platform decides which one
you need rather than asking you to work it out.

**A device that is already configured** — the usual case, and the one that applies when you
first point the manager at an existing network. It has an address, it is reachable, and it
needs nothing except credentials. Nothing on the device is changed.

**A device straight out of its box.** RouterOS ships on `192.168.88.1/24` with no DHCP client
and no default route, so a new switch is visible the moment it is plugged in — it announces
itself over MNDP and every managed neighbour reports it — but nothing can reach it. Until now
that meant Winbox and a MAC address. The platform can now configure it for you.

To start either workflow, open **Inventory → Devices**, choose **Discover**, and
select **Adopt Device** on the row.

## What it detects, and how

Neighbour discovery exposes two things before anything connects: the address and the system
identity. Both being factory defaults means a new device; neither means one already in
service.

| Signals | Verdict |
|---|---|
| On `192.168.88.1` **and** identity is `MikroTik` or just the product's name (`hAP`) | Brand-new device |
| Neither | Already configured |
| One but not the other | Brand-new, flagged as uncertain |

The dialog states what it found and what it will do about it, with a link to disagree.
Reachability is deliberately **not** used to decide: a configured switch in a VLAN the manager
cannot route to is unreachable *and* fully configured, and adopting it would rewrite addressing
it is already using.

!!! warning "The check that matters runs later"
    The verdict above is a guess from two fields. After authenticating and **before writing
    anything**, the device is inspected properly — identity, every address, every user account
    — and adoption stops if it does not look untouched. Overriding the dialog does not disable
    that; it is what protects a live switch from a wrong choice.

## What you need

**The password printed on the unit.** Modern MikroTik hardware ships with a unique password on
a sticker rather than a blank one, so there is nothing to pre-fill and nothing to guess. There
is no default and the API refuses the request without it.

**Or a new password, for a unit that has none** (#648). Older units, and ones reset without a
printed password, log in as `admin` with no password. Tick **This device has no password** and
enter a new password, at least 8 characters, twice. Once the device is confirmed
factory-default, adoption sets that password first, logs in with it, and only then changes
anything else. If either step fails, adoption stops there. The device is registered with the new
password.

**A managed device on the same broadcast domain.** The manager has no path to a factory device,
but a neighbour does. One is borrowed for about a minute. Any device that can see the new one
is offered, with the port it sees the new one on; pick whichever you would rather touch.

**A LAN port on the new device, if it's a home router.** On models such as the hAP, `ether1` is
the WAN port: discovery is off there and the factory firewall drops everything that comes in.
Connect it by any other port. Switches and most access points have no such port.

## Addressing

You choose how the device is addressed. None of it is inferred, because a wrong prefix or
gateway strands the device on both networks at once.

| Option | Notes |
|---|---|
| **Static** | Address, prefix and gateway. The prefix is not assumed to be /24, the gateway is not assumed to end in `.1`, and the gateway is checked to be reachable from the address |
| **DHCP** | A client is added and the lease read back to learn where the device landed. Consider a reservation — infrastructure benefits from a stable address |
| **Management VLAN** | Either option, on a tagged VLAN. A sub-interface is created to carry the address, and put in the same interface lists as the bridge (LAN, on the factory config), so the factory firewall lets management in on it |
| **VLAN interface name** | With a management VLAN. Suggested from the borrowed device: its own name for that VLAN (`L3_VLAN10_Server`), or one built the way most of its others are (`L3_VLAN20`). Otherwise `bridge-vlanN`. Change it if you like |

A static address is checked against the network first, using both ARP and ping from the
borrowed neighbour. Neither is sufficient alone: an address can answer ping while being absent
from the ARP cache, and an ARP entry can be a record of a *failed* lookup rather than a live
host. Adoption stops rather than handing a switch an address something else is using.

!!! note "If the VLAN is wrong"
    Operations are additive, so the factory address stays until the new one is proven. A
    management VLAN the uplink does not actually carry means verification fails and the device
    is left exactly as reachable as it was — still adoptable, not stranded.

## Networks with VLAN filtering

A new device sends untagged frames. On a bridge with VLAN filtering, a trunk that only takes
tagged frames shows the new device in **Discover** (discovery isn't filtered) but drops
everything else it sends. The same goes for an access port in a VLAN the borrowed device has no
interface in.

The dialog checks this when you pick the managed device, and says which port the new one is on
and whether it can be reached through it. When it can't, tick **Open *port* on *device* for this
adoption** and MikroMan opens the port for the length of the adoption:

1. It arms [Change Guard](change-guard.md) on the borrowed device, set to put the port back after
   10 minutes. If MikroMan stops or loses contact part-way, the device does it by itself, without
   a reboot
2. It adds a temporary VLAN with an ID nothing on the device uses, only between that port and the
   device itself, and puts the port's untagged frames in it. The new device can't reach the rest
   of the network this way, and nor can its factory DHCP server. The port keeps its tagged VLANs
3. It adopts the new device as usual, then connects to it on its tagged management VLAN
4. It puts the port back as it was, reads it again to be sure, and connects to the new device
   once more. Only then is the factory address removed

The port is put back when the adoption fails, too. This needs a management VLAN that the port
already carries tagged, since that's all that reaches the new device afterwards, and the borrowed
device needs RouterOS 7 with Change Guard on.

MikroMan won't open a port when:

- it reaches the borrowed device through that port, or can't tell which port it uses
- another known device is connected through the same port
- the borrowed device already has an address in `192.168.88.0/24`

Pick another managed device then, or prepare a port by hand.

### Preparing a port by hand

These commands do the same on a switch or router with a bridge called `bridge`, for a new device
on `ether5` that will be managed on VLAN 10. Use a VLAN ID you don't have yet instead of `4000`,
and a port other than the one you manage the device through. Turn on Safe Mode first.

```routeros
/interface bridge port print detail where interface=ether5
/interface vlan add name=adopt-temp interface=bridge vlan-id=4000
/interface bridge vlan add bridge=bridge vlan-ids=4000 tagged=bridge untagged=ether5
/interface bridge port set [find interface=ether5] pvid=4000 frame-types=admit-all
```

Note the port's `pvid` and `frame-types` from the first command. VLAN 10 must stay tagged on
`ether5`. Then adopt the device in MikroMan, with 10 as its **Management VLAN**. Once it's in the
device list, put the port back with the values you noted:

```routeros
/interface bridge port set [find interface=ether5] pvid=1 frame-types=admit-only-vlan-tagged
/interface bridge vlan remove [find vlan-ids=4000]
/interface vlan remove adopt-temp
```

Check that the new device still shows as online.

## What it does

1. Borrows the chosen neighbour and gives it a temporary address in the target's subnet, on
   the interface it reaches the device through. The temporary address is first checked to be unused
2. Confirms the device answers, and authenticates with the password you supplied
3. Confirms the device answering is the one you picked, by its MAC address
4. Confirms the device really is factory-default. If it can't read enough to tell, it stops
5. Checks the address you chose is free
6. Adds the address, the default route, and the identity — adding only, never replacing
7. Returns the neighbour to exactly how it was found
8. Confirms the manager can now reach the device: directly, or through an
   [SSH jump host](jump-hosts.md) when the site has a default one, or else when the borrowed
   neighbour is reached through one
9. Removes the factory `192.168.88.1` address, if you left that ticked
10. Registers the device as a router, switch or access point, by what it reports, and starts
    polling it, reached the same way it was checked

Every step is reported as it happens, so a failure says which one and why.

Removing the factory address is recommended and on by default: two un-adopted devices both
answering on `192.168.88.1` would collide.

## The borrowed device

It gets one temporary IP address, and that is all, unless you let it
[open the port](#networks-with-vlan-filtering). The address is removed on every path out of the
operation, including failures and refusals. Anything temporary is tagged, so leftovers can be
swept should the process ever be killed mid-flight. An operator or admin with fleet-wide access
can click **Clean up adoption** beside **Discovered Devices** on the Devices page: it reads every
managed device and removes only the addresses tagged `mtm-adopt-temporary`, then says how many it
removed. It waits while an adoption is running, since that one still needs its address. The API
is `POST /api/adoption/cleanup`.

## Security

The password is sent over plain HTTP. Factory units ship with HTTPS **disabled**, so there is
no encrypted path to a device in that state. It travels only between the borrowed neighbour and
the new device, on your local segment, for the duration of the adoption.

Changing the password afterwards is worth doing regardless: the factory one is printed on the
chassis and known to anyone with physical access. A new password set for a unit that had none
travels the same way, once.

## Troubleshooting

| Symptom | Cause |
|---|---|
| "Could not authenticate" | Wrong password. It is on the sticker, not blank |
| "didn't accept an empty password" | **This device has no password** was ticked, but the device has one. Enter it instead |
| "Couldn't set the new password" | The device refused the change. Nothing else was changed, and it still has no password |
| "does not look factory-default" | The device is in service. Add it normally with its credentials. Confirming it is factory-default in the dialog overrides only the guess made before connecting, not this check |
| "is not *MAC*" | A different device answered on that address, often a second unadopted unit on `192.168.88.1`. Adopt one at a time |
| "is not free" | Something already answers at that address |
| "no lease arrived" | DHCP chosen with no server on that segment |
| "not answering the API from the manager" | Configured, but unreachable — usually a wrong gateway or a VLAN the uplink does not carry. The factory address is still in place |
| "can't be reached through *device*" | The port the new device is on drops its untagged frames. See [Networks with VLAN filtering](#networks-with-vlan-filtering) |
| "couldn't be put back" | MikroMan lost contact with the borrowed device while its port was open. The device puts the port back by itself within 10 minutes of the start |
| Device not listed | Only MikroTik neighbours can be adopted. Run **Discover** and confirm a managed device can see it. On a home router, use a port other than `ether1`. If the managed device only runs discovery on some interfaces (`/ip neighbor discovery-settings`), the port has to be one of them |

## What it does not do

It does not configure anything on the new device beyond addressing and identity — no VLANs, no
ports, no firewall rules, beyond putting a management VLAN in the bridge's interface lists. Use [templates](commands.md#templates) and [bulk commands](commands.md) once the
device is under management.
