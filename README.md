# cockpit-adsbcot — ADS-B aircraft tracking for TAK, in your browser

A [Cockpit](https://cockpit-project.org/) web console plugin for
[ADSBCOT](https://github.com/snstac/adsbcot), the **ADS-B to TAK gateway**. Track
aircraft received on **1090 MHz ADS-B and 978 MHz UAT** (RTL-SDR, readsb, dump1090-fa)
and display them in **ATAK, WinTAK, iTAK, and TAK Server** as Cursor on Target —
flight tracking and air domain awareness for aerial firefighting, search & rescue,
and airspace monitoring. Service control, `/etc/default/adsbcot` configuration,
TAK TLS certificates, and live status — no SSH required.

# Installing

Install the `.deb` from the GitHub Releases page, or `make install` compiles and installs the package in `/usr/local/share/cockpit/`.

## Development checks

Use Node 22.12+ on the Node 22 line, Python 3 and OpenSSL. Run `make pkg/lib`
and `npm ci` once to fetch the pinned Cockpit sources and dependencies.
After setup the checks below run offline, without a running Cockpit or systemd:

```sh
npm run typecheck
npm run eslint -- --max-warnings 0
npm run stylelint -- --max-warnings 0
npm test
python3 -B -m unittest discover -s test -p test_install_tls.py
NODE_ENV=production npm run build
```

The editor supports single-line assignments. It preserves untouched lines and
edits the last occurrence of a duplicate key. Resolve unterminated quotes or
multiline continuations on disk before editing. Quote values that contain
whitespace followed by `#` or `;` to distinguish them from inline comments.

TLS uploads accept PEM certificates, certificate chains and private keys up
to 1 MiB per file. Upload a new pair together, or select one half to validate
against its installed counterpart. For encrypted PKCS#8 keys, enter the key
password in the configuration form before installing. The host's Python SSL
library checks parsing and key matching, not trust or expiration.

## The snstac TAK sensor ecosystem

Different sensor, same workflow — pick the gateway for your application; most have a
matching Cockpit plugin for browser-based management:

| Application | Gateway | Cockpit plugin |
|---|---|---|
| Aircraft via ADS-B (1090 MHz / 978 MHz UAT) | [adsbcot](https://github.com/snstac/adsbcot) | [cockpit-adsbcot](https://github.com/snstac/cockpit-adsbcot) |
| Ships & vessels via AIS | [aiscot](https://github.com/snstac/aiscot) | [cockpit-aiscot](https://github.com/snstac/cockpit-aiscot), [cockpit-aiscatcher](https://github.com/snstac/cockpit-aiscatcher) |
| Drone / UAS Remote ID (counter-UAS) | [dronecot](https://github.com/snstac/dronecot) | [cockpit-dronecot](https://github.com/snstac/cockpit-dronecot) |
| Own position via GPS/GNSS | [lincot](https://github.com/snstac/lincot) | [cockpit-lincot](https://github.com/snstac/cockpit-lincot), [cockpit-gps](https://github.com/snstac/cockpit-gps) |
| Radio direction finding (KrakenSDR) | [kraktak](https://github.com/snstac/kraktak) | — |
| APRS amateur radio | [aprscot](https://github.com/snstac/aprscot) | — |
| Weather stations | [windtak](https://github.com/snstac/windtak) | — |
| CoT routing / TAK Server bridging | [charontak](https://github.com/snstac/charontak) | — |

All gateways are built on [PyTAK](https://github.com/snstac/pytak), speak
**Cursor on Target (CoT)** to **ATAK, WinTAK, iTAK, TAK Server, and Mesh SA**, ship as
signed Debian/RPM packages at [snstac.github.io/packages](https://snstac.github.io/packages),
and come pre-installed on [AryaOS](https://github.com/snstac/aryaos), the
situational-awareness OS for Raspberry Pi.
