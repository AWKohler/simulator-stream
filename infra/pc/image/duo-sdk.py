#!/usr/bin/python3
"""duo-sdk APP.app: say that the app was built with the iOS 27.1 SDK.

iOS gives an app both of an iPhone Duo's screens in full only if it was built
with the SDK that knows the Duo. An app from an older Xcode is shown as a small
iPhone in a black box. The Mac that compiles for this host has Xcode 26, the
Macs that run the Duo themselves have Xcode 27.1: this makes the same project
look the same here as there. Programs already built with 27.1 or later are left
alone. The simulator does not check code signatures.
"""
import os
import plistlib
import struct
import sys

SDK = (27 << 16) | (1 << 8)
LC_BUILD_VERSION = 0x32


def stamp(path):
    with open(path, "r+b") as f:
        head = f.read(32)
        if len(head) < 32 or head[:4] != b"\xcf\xfa\xed\xfe":  # 64-bit Mach-O; the builds are arm64 only
            return
        count, size = struct.unpack_from("<II", head, 16)
        commands = f.read(size)
        at = 0
        for _ in range(count):
            if at + 8 > len(commands):
                return
            command, length = struct.unpack_from("<II", commands, at)
            if length < 8:
                return
            if command == LC_BUILD_VERSION and at + 24 <= len(commands):
                if struct.unpack_from("<I", commands, at + 16)[0] < SDK:
                    f.seek(32 + at + 16)
                    f.write(struct.pack("<I", SDK))
                return
            at += length


def main(app):
    for root, _, names in os.walk(app):
        for name in names:
            path = os.path.join(root, name)
            if os.path.isfile(path) and not os.path.islink(path):
                stamp(path)
    info_path = os.path.join(app, "Info.plist")
    with open(info_path, "rb") as f:
        info = plistlib.load(f)
    try:
        built_with = tuple(int(x) for x in str(info.get("DTPlatformVersion", "0")).split("."))
    except ValueError:
        built_with = (0,)
    if built_with < (27, 1):
        info.update(DTPlatformVersion="27.1", DTSDKName="iphonesimulator27.1")
        with open(info_path, "wb") as f:
            plistlib.dump(info, f, fmt=plistlib.FMT_BINARY)


main(sys.argv[1])
