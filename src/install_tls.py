"""Run via Cockpit with the upload on stdin, never in command arguments."""
import grp
import json
import os
import ssl
import sys
import tempfile
from pathlib import Path

NAMES = {"cert": "client.crt", "key": "client.key", "ca": "ca.crt"}


def install(upload, directory, gid):
    # Never follow a pre-existing symlink or stage in a writable directory.
    owner = os.geteuid()
    for folder in (directory.parent, directory):
        if not folder.exists():
            folder.mkdir(mode=0o750)
            os.chown(folder, owner, gid)
        info = folder.lstat()
        if folder.is_symlink() or not folder.is_dir() or info.st_uid != owner or info.st_mode & 0o022:
            raise ValueError(f"Unsafe ownership or permissions on {folder}")
        if folder == directory.parent and not (info.st_mode & 1 or (info.st_gid == gid and info.st_mode & 0o010)):
            raise ValueError(f"The adsbcot group needs search permission on {folder}")
    os.chown(directory, owner, gid)
    directory.chmod(0o750)

    with tempfile.TemporaryDirectory(dir=directory) as tmp:
        staged = {}
        for kind, name in NAMES.items():
            if kind not in upload:
                continue
            dest = directory / name
            path = Path(tmp) / name
            path.write_text(upload[kind], encoding="ascii")
            os.chown(path, owner, gid)
            path.chmod(0o640)
            staged[dest] = path
            if kind != "key":
                # Parse every certificate, not just the first one in a bundle.
                blocks = upload[kind].split("-----END CERTIFICATE-----")
                if len(blocks) < 2 or blocks[-1].strip():
                    raise ValueError(f"Invalid PEM data in {name}")
                for block in blocks[:-1]:
                    try:
                        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
                        context.load_verify_locations(cadata=block.strip() + "\n-----END CERTIFICATE-----\n")
                    except ssl.SSLError:
                        raise ValueError(f"Invalid certificate in {name}") from None

        cert = directory / NAMES["cert"]
        key = directory / NAMES["key"]
        if key in staged or (cert in staged and key.exists()):
            if cert not in staged and not cert.is_file():
                raise ValueError("Select the matching client certificate with the key.")
            if cert.is_symlink() or key.is_symlink():
                raise ValueError("Client credentials must not be symbolic links.")
            try:
                context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
                context.load_cert_chain(staged.get(cert, cert), staged.get(key, key),
                                        password=upload.get("password", ""))
            except ssl.SSLError:
                raise ValueError("Check the client certificate, matching key and key password.") from None

        # Back up before publishing. Each rename is atomic on this filesystem.
        backups = {}
        for dest in staged:
            if dest.is_symlink():
                raise ValueError(f"Refusing symbolic link: {dest}")
            if dest.exists():
                backups[dest] = Path(tmp) / (dest.name + ".bak")
                os.link(dest, backups[dest])
        installed = []
        try:
            for dest, path in staged.items():
                path.replace(dest)
                installed.append(dest)
        except OSError:
            for dest in installed:
                if dest in backups:
                    backups[dest].replace(dest)
                else:
                    dest.unlink()
            raise


if __name__ == "__main__":
    if os.geteuid() != 0:
        sys.exit("Administrator access is required to install TLS files.")
    try:
        install(json.load(sys.stdin), Path("/etc/adsbcot/tls"), grp.getgrnam("adsbcot").gr_gid)
    except KeyError:
        sys.exit("Missing adsbcot group. Check the ADSBCOT installation.")
    except (OSError, ValueError) as exc:
        sys.exit(str(exc))
