-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Keep PipeWire away from the DE-19's sound card: the remoteg90ctl server opens
-- it directly through ALSA, and its output is the radio's audio input, so no
-- sound of the system or of another program may reach it (AGENTS.md section 3).
-- The vendor/product are those of the C-Media card in the owner's DE-19
-- (0d8c:0012, as in 92-remoteg90ctl-audio.rules); check yours with `lsusb`.
-- WirePlumber 0.4 (Lua) syntax; for WirePlumber 0.5 use 51-remoteg90ctl-radio.conf.
--
-- Install for the desktop user:
--   mkdir -p ~/.config/wireplumber/main.lua.d
--   cp deploy/wireplumber/51-remoteg90ctl-radio.lua ~/.config/wireplumber/main.lua.d/
--   systemctl --user restart wireplumber
table.insert(alsa_monitor.rules, {
  matches = {
    {
      { "device.vendor.id", "equals", "0x0d8c" },
      { "device.product.id", "equals", "0x0012" },
    },
  },
  apply_properties = {
    ["device.disabled"] = true,
  },
})
