"""Verify an immutable GitHub Production package and create a portable Vercel input."""

import argparse
import hashlib
import io
import json
import os
import posixpath
import re
import sys
import tarfile
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path, PurePosixPath


PACKAGE = 'smartkpi-production-prebuilt.tgz'
INVENTORY = 'production-build-inventory.json'
RECEIPT = 'production-package.receipt.json'
OUTPUT = '.vercel/output'
MAX_ARCHIVE = 48 * 1024**2
MAX_EXPANDED = 256 * 1024**2
MAX_ENTRIES = 6000
PRIVATE = re.compile(r'(?:^|/)(?:\.env(?:\.[^/]*)?|\.npmrc|id_rsa|id_ed25519|credentials\.json)$|\.(?:pem|key|pfx|p12|dpapi)$', re.I)
WINDOWS_DEVICE = re.compile(r'^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)', re.I)


def require(condition, code):
    if not condition:
        raise ValueError(code)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def portable_path(path):
    return (not path or all(part not in {'', '.', '..'} and not part.endswith((' ', '.'))
            and not WINDOWS_DEVICE.match(part) and not re.search(r'[<>:"\\|?*\x00-\x1f]', part)
            for part in path.split('/'))) and not PRIVATE.search(path)


def bundle(path, binding):
    require(all(re.fullmatch('[a-f0-9]{40}', binding[k]) for k in ('candidate', 'tree', 'toolingCommit'))
            and all(re.fullmatch('[a-f0-9]{64}', binding[k]) for k in ('packagerSha256', 'artifactSha256', 'archiveSha256')),
            'PRODUCTION_ARTIFACT_BINDING_INVALID')
    require(path.is_file() and 0 < path.stat().st_size <= MAX_ARCHIVE + 8 * 1024**2, 'PRODUCTION_ARTIFACT_ZIP_SIZE_INVALID')
    raw = path.read_bytes()
    require(sha256(raw) == binding['artifactSha256'], 'PRODUCTION_ARTIFACT_PROVIDER_ZIP_DIGEST_MISMATCH')
    with zipfile.ZipFile(io.BytesIO(raw)) as zipped:
        files = zipped.infolist()
        require(len(files) == 3 and {file.filename for file in files} == {PACKAGE, INVENTORY, RECEIPT}, 'PRODUCTION_ARTIFACT_ZIP_LAYOUT_INVALID')
        for file in files:
            limit = MAX_ARCHIVE if file.filename == PACKAGE else 4 * 1024**2
            require(0 < file.file_size <= limit, 'PRODUCTION_ARTIFACT_ZIP_ENTRY_SIZE_INVALID')
        archive = zipped.read(PACKAGE)
        inventory_raw = zipped.read(INVENTORY)
        receipt = json.loads(zipped.read(RECEIPT))
    tooling_ref = binding.get('toolingRef')
    if binding['toolingCommit'] == binding['candidate']:
        tooling_ref = binding['ref']
    require(isinstance(tooling_ref, str) and tooling_ref.startswith('refs/heads/sornar/dev/release/'), 'PRODUCTION_ARTIFACT_TOOLING_REF_REQUIRED')
    required = {'schema': 'smartkpi.production-prebuilt-package.v1', 'status': 'PASS', 'repository': 'sornar/pm-workspace',
                'ref': binding['ref'], 'commit': binding['candidate'], 'tree': binding['tree'], 'target': 'production',
                'toolingCommit': binding['toolingCommit'], 'toolingRef': tooling_ref, 'runId': str(binding['run']),
                'runAttempt': str(binding['attempt']), 'productionPackagerSha256': binding['packagerSha256'],
                'platform': 'linux/x64', 'vercel': '66.0.0', 'buildRoot': '.', 'outputVersion': 3, 'archive': PACKAGE,
                'archiveSha256': binding['archiveSha256'], 'inventorySha256': sha256(inventory_raw), 'archiveBytes': len(archive)}
    require(all(receipt.get(key) == value for key, value in required.items()) and sha256(archive) == binding['archiveSha256'],
            'PRODUCTION_ARTIFACT_RECEIPT_MISMATCH')
    preview = receipt['sourcePreviewWorkflow']
    require(re.fullmatch('[1-9][0-9]*', str(preview['run'])) and re.fullmatch('[1-9][0-9]*', str(preview['attempt']))
            and re.fullmatch('[1-9][0-9]*', str(preview['artifactId'])) and re.fullmatch('[a-f0-9]{64}', preview['artifactSha256'])
            and (binding['toolingCommit'] != binding['candidate'] or
                 (str(preview['run']) == str(binding['run']) and str(preview['attempt']) == str(binding['attempt']))),
            'PRODUCTION_ARTIFACT_PREVIEW_SOURCE_MISMATCH')
    start, end = (datetime.fromisoformat(receipt[key]) for key in ('buildStartedAt', 'buildCompletedAt'))
    bangkok = timezone(timedelta(hours=7))
    require(start.utcoffset() == end.utcoffset() == timedelta(0) and timedelta(0) <= end - start <= timedelta(minutes=13)
            and receipt['releaseTimezone'] == 'Asia/Bangkok' and receipt['releasedAt'] in
            {time.astimezone(bangkok).date().isoformat() for time in (start, end)}, 'PRODUCTION_ARTIFACT_BUILD_DATE_INVALID')
    inventory = json.loads(inventory_raw)
    require(all(inventory.get(k) == receipt[k] for k in ('commit', 'tree', 'target')), 'PRODUCTION_ARTIFACT_INVENTORY_SCOPE_INVALID')
    return archive, inventory, receipt


def verified_files(archive, inventory, receipt):
    entries = inventory['entries']
    expected = {entry['path']: entry for entry in entries}
    require(0 < len(expected) == len(entries) <= MAX_ENTRIES, 'PRODUCTION_ARTIFACT_INVENTORY_SIZE_INVALID')
    measured, contents = {}, {}
    bytes_used, runtimes = 0, 0
    with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as archive_file:
        for member in archive_file:
            name = member.name
            require(name == OUTPUT or name.startswith(OUTPUT + '/'), 'PRODUCTION_ARTIFACT_ARCHIVE_PATH_INVALID')
            path = '' if name == OUTPUT else name[len(OUTPUT)+1:]
            require(portable_path(path) and path in expected and path not in measured and not member.mode & 0o7000,
                    'PRODUCTION_ARTIFACT_ARCHIVE_PATH_INVALID')
            entry = {'path': path, 'mode': member.mode & 0o7777}
            if member.isfile():
                bytes_used += member.size
                require(bytes_used <= MAX_EXPANDED and not member.mode & 0o111, 'PRODUCTION_ARTIFACT_FILE_LIMIT_OR_MODE_INVALID')
                data = archive_file.extractfile(member).read()
                contents[path] = data
                entry.update(type='file', bytes=len(data), sha256=sha256(data))
                if path.startswith('functions/') and path.endswith('/.next/required-server-files.json'):
                    require(json.loads(data)['config']['env'] == {'NEXT_PUBLIC_BUILD_SHA': receipt['commit'],
                            'NEXT_PUBLIC_RELEASED_AT': receipt['releasedAt']}, 'PRODUCTION_ARTIFACT_COMPILED_IDENTITY_INVALID')
                    runtimes += 1
            elif member.isdir():
                entry.update(type='directory')
            elif member.issym():
                require(not PurePosixPath(member.linkname).is_absolute() and not re.search(r'[:\\\x00-\x1f]', member.linkname),
                        'PRODUCTION_ARTIFACT_SYMLINK_TARGET_INVALID')
                entry.update(type='symlink', target=member.linkname)
            else:
                raise ValueError('PRODUCTION_ARTIFACT_SPECIAL_FILE_REJECTED')
            measured[path] = entry
    require(measured == expected and bytes_used == inventory['bytes'] == receipt['expandedBytes']
            and len(measured) == receipt['verifiedPaths'] and 0 < runtimes == receipt['runtimeConfigs'], 'PRODUCTION_ARTIFACT_ARCHIVE_INVENTORY_MISMATCH')
    builds = json.loads(contents['builds.json'])
    require(sha256(contents['builds.json']) == receipt['buildsJsonSha256'] and not builds.get('error')
            and builds['target'] == 'production' and builds['cliVersion'] == receipt['vercel']
            and json.loads(contents['config.json'])['version'] == 3, 'PRODUCTION_ARTIFACT_BUILD_OUTPUT_INVALID')
    return measured, contents


def portable_entries(entries):
    plan = {name: name for name, item in entries.items() if item['type'] != 'symlink'}
    count = 0
    for name, item in entries.items():
        if item['type'] != 'symlink':
            continue
        target = posixpath.normpath(posixpath.join(posixpath.dirname(name), item['target']))
        require(target in entries and entries[target]['type'] == 'directory', 'PRODUCTION_ARTIFACT_SYMLINK_TARGET_INVALID')
        ancestors = (*PurePosixPath(name).parents, *PurePosixPath(target).parents)
        require(all(entries.get(parent.as_posix(), {}).get('type') != 'symlink' for parent in ancestors),
                'PRODUCTION_ARTIFACT_NESTED_LINK_REJECTED')
        subtree = {path: entry for path, entry in entries.items() if path == target or path.startswith(target + '/')}
        require(all(row['type'] != 'symlink' for row in subtree.values()) and any(row['type'] == 'file' for row in subtree.values()),
                'PRODUCTION_ARTIFACT_NESTED_LINK_REJECTED')
        if name.endswith('.func'):
            require(subtree.get(target + '/.vc-config.json', {}).get('type') == 'file', 'PRODUCTION_ARTIFACT_FUNCTION_CONFIG_REQUIRED')
        for path in subtree:
            alias = name + path[len(target):]
            require(alias not in plan and portable_path(alias), 'PRODUCTION_ARTIFACT_MATERIALIZATION_COLLISION')
            plan[alias] = path
            require(len(plan) <= 14999, 'PRODUCTION_ARTIFACT_NORMALIZED_LIMIT_EXCEEDED')
        count += 1
    require(sum(entries[source].get('bytes', 0) for source in plan.values()) <= MAX_EXPANDED
            and len(plan) == len({path.casefold() for path in plan}) and entries['']['type'] == 'directory',
            'PRODUCTION_ARTIFACT_NORMALIZED_LIMIT_EXCEEDED')
    for path in plan:
        if path:
            parent = posixpath.dirname(path)
            require(parent in plan and entries[plan[parent]]['type'] == 'directory', 'PRODUCTION_ARTIFACT_DIRECTORY_REQUIRED')
    return plan, count


def windows_path(directory):
    if os.name != 'nt':
        return directory
    path = str(directory)
    return Path('\\\\?\\UNC\\' + path[2:] if path.startswith('\\\\') else '\\\\?\\' + path)


def materialize(destination, plan, entries, contents):
    require(destination.is_absolute() and not destination.exists() and not destination.is_symlink()
            and destination.parent.is_dir() and destination.parent.resolve() == destination.parent, 'PRODUCTION_ARTIFACT_FRESH_DESTINATION_REQUIRED')
    destination.mkdir()
    output = windows_path(destination) / OUTPUT
    output.mkdir(parents=True)
    rows = []
    for path, original in sorted(plan.items(), key=lambda row: (row[0].count('/'), row[0])):
        entry = entries[original]
        if entry['type'] == 'directory':
            if path:
                (output / path).mkdir()
            rows.append((path+'/', 0, '-'))
        else:
            with (output / path).open('xb') as target:
                target.write(contents[original])
            raw = (output / path).read_bytes()
            require(len(raw) == entry['bytes'] and sha256(raw) == entry['sha256'], 'PRODUCTION_ARTIFACT_NORMALIZED_BYTES_CHANGED')
            rows.append((path, entry['bytes'], entry['sha256']))
    ordered = sorted(rows, key=lambda item: item[0].encode('utf-16-be'))
    return sha256(''.join(f'{name}\0{size}\0{digest}\n' for name, size, digest in ordered).encode('utf-8'))


def verify(path, binding, destination=None):
    archive, inventory, receipt = bundle(path, binding)
    entries, contents = verified_files(archive, inventory, receipt)
    plan, links = portable_entries(entries)
    digest = materialize(destination, plan, entries, contents) if destination else None
    return {'status': 'MATERIALIZED' if destination else 'VERIFIED', 'candidate': receipt['commit'], 'tree': receipt['tree'],
            'artifactSha256': binding['artifactSha256'], 'archiveSha256': receipt['archiveSha256'], 'inputSha256': digest,
            'verifiedPaths': len(entries), 'normalizedPaths': len(plan), 'materializedLinks': links, 'runtimeConfigs': receipt['runtimeConfigs']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('artifact', type=Path)
    parser.add_argument('binding', type=Path)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    require(args.binding.is_file() and args.binding.stat().st_size <= 1024**2, 'PRODUCTION_ARTIFACT_BINDING_REQUIRED')
    print(json.dumps(verify(args.artifact, json.loads(args.binding.read_text(encoding='utf-8-sig')), args.output)))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError, AttributeError, tarfile.TarError, zipfile.BadZipFile) as error:
        code = str(error)
        print(code if re.fullmatch('[A-Z_]+', code) else 'PRODUCTION_ARTIFACT_REFUSED', file=sys.stderr)
        sys.exit(1)
