#!/usr/bin/env python3
"""Build an architecture-independent APKv3 package with apk mkpkg."""
from __future__ import annotations

import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = ROOT / "package/luci-app-webrtc-guard"
DEFAULT_APK = ROOT / ".tools/apk-prefix/bin/apk"


def makefile_fields() -> tuple[str, str, str]:
    makefile = (PACKAGE / "Makefile").read_text()
    version = re.search(r"^PKG_VERSION:=(.+)$", makefile, re.M)[1]
    release = re.search(r"^PKG_RELEASE:=(.+)$", makefile, re.M)[1]
    dependencies = re.search(r"^  DEPENDS:=(.+)$", makefile, re.M)[1]
    dependencies = " ".join(dependencies.replace("+", "").split())
    return version, release, dependencies


def hook_script(name: str) -> str:
    makefile = (PACKAGE / "Makefile").read_text()
    return (
        re.search(
            rf"define Package/luci-app-webrtc-guard/{name}\n(.*?)\nendef",
            makefile,
            re.S,
        )[1].replace("$$", "$")
        + "\n"
    )


def find_apk() -> Path:
    env = os.environ.get("APK")
    if env:
        return Path(env)
    if DEFAULT_APK.is_file():
        return DEFAULT_APK
    which = shutil.which("apk")
    if which:
        return Path(which)
    raise SystemExit(
        "apk mkpkg not found. Run: sh tools/bootstrap_apk_tools.sh"
    )


def apk_env(apk: Path) -> dict[str, str]:
    env = os.environ.copy()
    prefix = apk.resolve().parent.parent
    # Ubuntu meson uses lib/<triplet> unless --libdir=lib is passed.
    libs = [prefix / "lib", *sorted(prefix.glob("lib/*-linux-gnu"))]
    extras = os.pathsep.join(str(path) for path in libs if path.is_dir())
    if extras:
        for key in ("DYLD_LIBRARY_PATH", "LD_LIBRARY_PATH"):
            current = env.get(key, "")
            env[key] = extras if not current else f"{extras}{os.pathsep}{current}"
    return env


def ensure_mkpkg(apk: Path) -> None:
    result = subprocess.run(
        [str(apk), "mkpkg", "-I", "name:probe"],
        capture_output=True,
        text=True,
        env=apk_env(apk),
    )
    combined = f"{result.stdout}\n{result.stderr}".lower()
    if "unrecognized" in combined or "unknown applet" in combined:
        raise SystemExit(f"{apk} has no mkpkg (rebuild apk-tools with -Dminimal=false)")


def chmod_file(path: Path, mode: int) -> None:
    path.chmod(mode | stat.S_IRUSR | stat.S_IRGRP | stat.S_IROTH)


def stage_payload(dest: Path) -> None:
    for source, prefix in ((PACKAGE / "root", ""), (PACKAGE / "htdocs", "www")):
        for path in source.rglob("*"):
            if not path.is_file():
                continue
            target = dest / prefix / path.relative_to(source)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, target)
            rel = path.relative_to(source).as_posix()
            executable = prefix == "" and (
                rel.startswith("etc/init.d/")
                or rel.startswith("etc/uci-defaults/")
                or rel.startswith("usr/libexec/")
            )
            chmod_file(target, 0o755 if executable else 0o644)
    for path in [dest, *dest.rglob("*")]:
        os.utime(path, (0, 0))


def write_openwrt_apk_meta(files: Path) -> None:
    pkg = "luci-app-webrtc-guard"
    conf = "/etc/config/webrtc-guard"
    meta = files / "lib/apk/packages"
    meta.mkdir(parents=True, exist_ok=True)
    (meta / f"{pkg}.conffiles").write_text(f"{conf}\n")
    digest = hashlib.sha256((files / "etc/config/webrtc-guard").read_bytes()).hexdigest()
    (meta / f"{pkg}.conffiles_static").write_text(f"{conf} {digest}\n")
    keep = files / "lib/upgrade/keep.d"
    keep.mkdir(parents=True, exist_ok=True)
    (keep / pkg).write_text(f"{conf}\n")
    list_file = meta / f"{pkg}.list"
    paths = {
        "/" + path.relative_to(files).as_posix()
        for path in files.rglob("*")
        if path.is_file() or path.is_symlink()
    }
    paths.add(f"/lib/apk/packages/{pkg}.list")
    list_file.write_text("\n".join(sorted(paths)) + "\n")
    for path in (meta / f"{pkg}.conffiles", meta / f"{pkg}.conffiles_static", keep / pkg, list_file):
        chmod_file(path, 0o644)


def maybe_root_chown(stage: Path) -> None:
    if os.geteuid() != 0:
        return
    for path in [stage, *stage.rglob("*")]:
        os.chown(path, 0, 0)


def build(output: Path) -> Path:
    version, release, dependencies = makefile_fields()
    apk_version = f"{version}-r{release}"
    apk = find_apk()
    ensure_mkpkg(apk)
    output.mkdir(parents=True, exist_ok=True)
    target = output / f"luci-app-webrtc-guard_{apk_version}_noarch.apk"
    with tempfile.TemporaryDirectory() as scratch:
        root = Path(scratch)
        files = root / "files"
        scripts = root / "scripts"
        files.mkdir()
        scripts.mkdir()
        stage_payload(files)
        write_openwrt_apk_meta(files)
        for path in [files, *files.rglob("*")]:
            os.utime(path, (0, 0))
        maybe_root_chown(files)
        # mkpkg records owners by name via /etc/passwd; map this uid to root
        # so the APK does not ship the build user's name onto the router.
        idroot = root / "idroot/etc"
        idroot.mkdir(parents=True)
        uid, gid = os.getuid(), os.getgid()
        (idroot / "passwd").write_text(f"root:x:{uid}:{gid}:root:/root:/bin/sh\n")
        (idroot / "group").write_text(f"root:x:{gid}:\n")
        postinst = scripts / "post-install"
        prerm = scripts / "pre-deinstall"
        postinst.write_text(hook_script("postinst"))
        prerm.write_text(hook_script("prerm"))
        chmod_file(postinst, 0o755)
        chmod_file(prerm, 0o755)
        os.utime(postinst, (0, 0))
        os.utime(prerm, (0, 0))
        cmd = [
            str(apk),
            "--root", str(root / "idroot"),
            "mkpkg",
            "--no-xattrs",
            "--compat=3.0.0",
            "-I", "name:luci-app-webrtc-guard",
            "-I", f"version:{apk_version}",
            "-I", "arch:noarch",
            "-I", "license:GPL-2.0-only",
            "-I", "origin:luci-app-webrtc-guard",
            "-I", "url:https://github.com/Y2zz/openwrt-webrtc-guard",
            "-I", "description:LuCI STUN/TURN and UDP traffic guard for firewall4",
            "-I", f"depends:{dependencies}",
            "-s", f"post-install:{postinst}",
            "-s", f"post-upgrade:{postinst}",
            "-s", f"pre-deinstall:{prerm}",
            "-F", str(files),
            "-o", str(target),
        ]
        env = apk_env(apk)
        env["SOURCE_DATE_EPOCH"] = "0"
        packed = subprocess.run(cmd, capture_output=True, text=True, env=env)
        if packed.returncode:
            raise SystemExit(
                "apk mkpkg failed:\n"
                f"{packed.stdout}\n{packed.stderr}".strip()
            )
    return target


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist")
    print(build(parser.parse_args().output))
