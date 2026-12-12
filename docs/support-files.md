# Support files

MikroTik support asks for a **support file** (`supout.rif`) when something is wrong with a
router: a snapshot of its state, logs, configuration and hardware. **Operations → Support Files**
reads one here, so you can look through it yourself without sending it to MikroTik or a
website (#483).

## Opening a support file

**Choose a .rif file** opens one made in Winbox (**Files → Make Supout.rif**) or one someone
sent you. It's decoded in your browser: the file isn't uploaded to MikroTik Manager or
anywhere else.

The file opens as a list of its sections (`resource`, `log`, `export`, `interface` and so on,
about 80 to 90 on RouterOS 7), each with its size. **Search every section** narrows the list to
the sections that mention what you typed, with how many times, and highlights it.
**Save .rif** saves the file as it is, to send to MikroTik support.

## Making one on a device

**Make One on a Device** (or **Support file** on a device's page) makes the file on the device,
reads it back and opens it, in one step:

- It needs RouterOS 7.13 or later, which can hand files over the API. On older versions, and
  on devices managed over SSH only, make it in Winbox and open it here.
- It's heavy work for the device while it runs: about 35 seconds on a wAP ax, longer on a
  slow device.
- It's written to the device's storage first, so the device needs about 2.5 MB free (the
  expected size plus room for RouterOS itself); otherwise it isn't made.
- The file is removed from the device as soon as it's read, and MikroTik Manager keeps it only
  until your browser collects it (15 minutes at most).
- A support file describes the whole router, configuration included, so making one takes the
  **admin** role in the device's site.
