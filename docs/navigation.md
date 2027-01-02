# Finding pages in MikroMan

This guide covers the v1.2 sidebar. The site switcher is at the top. The sections
below it share one scrollable menu. **Settings** and the online device count sit
at the bottom. Disabled devices are left out of the count.

## Sidebar sections

| Section | Pages |
| --- | --- |
| **Monitor** | **Dashboard**, [Topology](topology.md), [Traffic](traffic.md), **Events** |
| **Inventory** | [Devices](devices.md), [Clients](clients.md), [IPAM](ipam.md), [Sites](sites.md) |
| **Connectivity** | [Wireless](wireless.md), [Network Services](network-services.md) |
| **Security & Access** | [Security](security.md), [Credentials](devices.md#device-credentials), [User Manager](user-manager.md), [Certificates](certificates.md) |
| **Operations** | [Firmware](firmware.md), [Bulk Commands](commands.md), [Timed Changes](devices.md#timed-changes), [Templates](commands.md#templates), [Backups](backups.md), [Support Files](support-files.md) |

**Monitor → Events** opens Device Logs. For firewall packet logs or connection records,
expand **Security** with its chevron and choose [Firewall Logs](firewall-events.md),
[Sessions](sessions.md), [Client Isolation](client-isolation.md),
[Shared Address Lists](shared-lists.md) or [Country & AS Lists](geo-lists.md). The **Security** label opens the security overview.
**Certificates** is available to fleet admins. **User Manager** appears where
MikroMan has found a device running it in the current scope.

## Device shortcuts

Open **Inventory → Devices**. If multiple device type shortcuts are available,
expand **Devices** and choose **All Devices**, **Routers**, **Switches** or
**Wireless APs**. The shortcuts depend on the devices in your current scope. **Gateways** is there
too once another make's router or firewall is read over SNMP. Devices read over SNMP are listed in
their role's shortcut, in their own group below the MikroTik ones ([SNMP devices](gateways.md)).
For **Wireless Systems**, use the type filter on the Devices page.

## Wireless and network services

Expand **Connectivity → Wireless** for **Overview**, **Radios & SSIDs**,
[Site Wi-Fi](site-wifi.md), and **Guest WiFi**. Wireless appears when the scope
includes managed devices with Wi-Fi radios or a CAPsMAN controller.

Expand **Connectivity → Network Services** to open its **Overview** or a service
page. See [Network Services](network-services.md) for what each page does.
**MLAG** appears when MikroMan finds an MLAG peer port in the current scope.

## Switch scope or manage sites

Use the [site switcher](sites.md#creating-and-switching) below the logo to choose
a site, a group, or **All Sites**. A site-limited account sees **All My Sites**.
The switcher changes which devices and data you see on the current page. Use
**Inventory → Sites** for the sites list, map, and group management.

## Settings

Fleet admins and operators can use the **Notifications** bell in the top bar to see recent
alert deliveries across the fleet. Long messages show a two-line preview. Choose **Show more**
to read the full message or **View alert history** to open **Settings → Alerting**. Alerts
appear here after a delivery attempt to a matching channel.

The Settings link opens **Preferences**. Choose a section from the Settings sidebar
on desktop or the **Settings section** picker on mobile. **Back to app** returns to
the main workspace.

- **My Account:** your time format and sign-in options. Fleet admins and operators can also set appearance for this browser.
- **Access & Security:** users, single sign-on, login limits, the manager’s web certificate, SSH keys, and the audit log.
- **Fleet:** polling, log sources, alerting, automation, tags, maintenance, change control, and device backup policy.
- **Platform:** [MikroMan Health](configuration.md#mikroman-health), general settings, data retention, server backup, Local-Only Mode, and AI connections.

[Your role](configuration.md#who-sees-settings) determines which sections and controls are available.
Device exports are listed under **Operations → Backups**. Use **Settings → Server Backup**
to back up or restore MikroMan itself.

## Desktop and mobile

On desktop, **Collapse sidebar**, beside **Settings**, switches to an icon rail.
Choose **Expand sidebar** to see labels and expand groups again. This browser
remembers your choice.

On mobile, use **Open menu** in the top bar. The site switcher and footer stay in
view while the links scroll. Choose a page, tap **Close menu**, or press
**Escape** to close the drawer.
