import gzip
import hashlib
import json
import posixpath
import sys
import tarfile
from pathlib import Path, PurePosixPath


def inventory(archive, prefix):
    result = {}
    for member in archive.getmembers():
        name = PurePosixPath(member.name)
        assert name.as_posix() == member.name and not name.is_absolute()
        assert '..' not in name.parts
        assert member.name == prefix or member.name.startswith(prefix + '/')
        assert member.isfile() or member.isdir() or member.issym()
        if member.issym():
            target = posixpath.normpath(posixpath.join(posixpath.dirname(member.name), member.linkname))
            assert not member.linkname.startswith('/') and target.startswith(prefix + '/')
        relative = member.name[len(prefix):]
        assert relative not in result
        digest = hashlib.sha256(archive.extractfile(member).read()).hexdigest() if member.isfile() else None
        result[relative] = (member.type, member.mode, member.linkname, digest)
    return result


output = Path(sys.argv[1])
archive_path = output / 'build-output.tar.gz'
transport = output / 'release-prebuilt-transport.tgz'
verification = json.loads((output / 'native-build-output-verification.json').read_text())
assert verification['commit'] == '67532acc17c51707ce4426d2f8246096752fd2bc'
assert hashlib.sha256(archive_path.read_bytes()).hexdigest() == verification['archiveSha256']
with tarfile.open(archive_path) as original:
    before = inventory(original, 'output')
    assert len(before) == verification['entries']
    assert json.load(original.extractfile('output/builds.json'))['target'] == 'production'
    with transport.open('xb') as file:
        with gzip.GzipFile(fileobj=file, mode='wb', mtime=0) as compressed:
            with tarfile.open(fileobj=compressed, mode='w', format=tarfile.PAX_FORMAT) as dest:
                for member in original.getmembers():
                    new = tarfile.TarInfo('.vercel/' + member.name)
                    new.type, new.size, new.mode, new.linkname = member.type, member.size, member.mode, member.linkname
                    dest.addfile(new, original.extractfile(member) if member.isfile() else None)

with tarfile.open(transport) as packet:
    assert inventory(packet, '.vercel/output') == before
payload = transport.read_bytes()
receipt = {
    'status': 'PASS', 'target': 'production', 'commit': verification['commit'],
    'archiveSha256': verification['archiveSha256'], 'transportSha256': hashlib.sha256(payload).hexdigest(),
    'fileUid': hashlib.sha1(payload).hexdigest(), 'bytes': len(payload), 'verifiedPaths': len(before),
    'transport': transport.name,
}
with (output / 'transport-verified.json').open('x') as file:
    json.dump(receipt, file, indent=2)
    file.write('\n')
