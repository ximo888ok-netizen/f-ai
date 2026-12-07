import base64
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import github_release as github
import publish as service


def release(tag, prerelease=True, draft=False):
    return {"tag_name":tag,"prerelease":prerelease,"draft":draft,"published_at":"2026-01-01T00:00:00Z"}


class ReleaseSelection(unittest.TestCase):
    def test_paged_selection_matches_repo_workflow(self):
        pages = [
            [release("v0.3.6测试"),release("v8.0.0-preview"),release("v200.0.0", True),
             release("v9.0.0测试", True, True),release("v0.3.99999测试")] * 20,
            [release("v0.3.7测试"), release("v0.3.6", False), release("v6.0.0测试", False)],
        ]
        seen = []
        def page(index):
            seen.append(index)
            return pages[index - 1]
        result = github.select_release(page, github.CHANNELS, service.version_tuple)
        self.assertEqual((result[0], result[1]["tag_name"]), ("0.3.7", "v0.3.7测试"))
        self.assertEqual(seen, [1, 2])
        pages[1].append(release("v0.12.0", False))
        self.assertEqual(github.select_release(page, {"stable"}, service.version_tuple)[0], "0.12.0")
        pages[1].append(release("v0.12.0测试"))
        self.assertFalse(github.select_release(page, github.CHANNELS, service.version_tuple)[1]["prerelease"])
        self.assertEqual(github.select_release(page, {"tested-prerelease"}, service.version_tuple)[1]["tag_name"], "v0.12.0测试")

    def test_unpublished_other_tags_and_leading_zero_never_selected(self):
        rows = [release("v1.1.9-beta"),release("v01.3.7测试"),release("v0.3.7"),release("v0.3.7测试",False),
                {**release("v9.1.1测试"), "published_at": None}]
        self.assertIsNone(github.select_release(lambda _: rows, github.CHANNELS, service.version_tuple))


class Publication(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.pub, self.web = self.root/"public", self.root/"downloads"
        self.pub.mkdir()
        self.web.mkdir()
        (self.root/"staging").mkdir(mode=0o700)
        self.key = self.root/"test-only.pem"
        subprocess.run(["openssl","genrsa","-out",str(self.key),"2048"],check=True,stderr=subprocess.DEVNULL)
        self.key.chmod(0o600)
        self.mock("ROOT", self.root)
        self.mock("KEY", self.key)
        # Test roots on developers' machines typically live under a writable OS temp directory.
        self.mock("checked_directory", lambda p: None)
        if os.name == "nt" or os.geteuid() != 0:
            self.mock("open_regular", lambda p, private=False: p.open("rb"))
        if os.name == "nt":
            self.mock("sync_dir", lambda p: None)
            original_readlink = os.readlink
            def windows_readlink(*a, **kw):
                result = original_readlink(*a, **kw)
                return result.replace("\\", "/") if result in ("current\\latest.json","..\\legacy-bootstrap") else result
            p = patch.object(os,"readlink",windows_readlink)
            p.start()
            self.addCleanup(p.stop)
            def windows_point(link, target):
                link.unlink(missing_ok=True)
                link.symlink_to(Path(target),target_is_directory=link == self.pub/"current")
            self.mock("point", windows_point)

    def mock(self,key,value):
        p = patch.object(service,key,value)
        p.start()
        self.addCleanup(p.stop)

    def package(self, byte):
        f = self.root / ("source-" + str(byte) + ".exe")
        data = bytearray([byte]) * service.MIN_SIZE
        data[:2], data[60:64], data[128:132] = b"MZ", (128).to_bytes(4, "little"), b"PE\0\0"
        f.write_bytes(data)
        return f, hashlib.sha256(data).hexdigest()

    def test_offline_github_pull_uses_published_asset_ids_and_checks_content(self):
        a, h = self.package(9)
        raw = a.read_bytes()
        side = f"{h}  {service.EXE}\r\n".encode()
        rec = {**release("v0.3.7测试"),"assets":[
            {"id":17,"name":service.EXE,"state":"uploaded","size":len(raw),"digest":"sha256:"+h},
            {"id":18,"name":service.SUM,"state":"uploaded","size":len(side)}]}
        source = {"/releases?per_page=100&page=1": json.dumps([rec]).encode(), "/releases/assets/17":raw,
                  "/releases/assets/18":side}
        prefix = "https://api.github.com/repos/ximo888ok-netizen/f-ai"
        calls = []
        class OfflineOpener:
            def open(self,req,timeout):
                if not req.full_url.startswith(prefix):
                    raise AssertionError("unexpected origin")
                path = req.full_url[len(prefix):]
                calls.append(path)
                return io.BytesIO(source[path])
        def pull(current=None):
            github.pull(self.root,service.EXE,service.SUM,current,service.version_tuple,service.expected_sum,
                        lambda p,v,c: service.publish(p,v,c,self.web),lambda _: {})
        with patch.object(github.urllib.request,"build_opener",return_value=OfflineOpener()):
            source["/releases/assets/17"] = b"wrong"
            with self.assertRaisesRegex(ValueError,"incomplete"):
                pull()
            self.assertFalse((self.pub/"latest.json").exists())
            source["/releases/assets/17"] = raw
            pull()
            current = json.loads((self.pub/"latest.json").read_bytes())
            self.assertEqual(current["version"],"0.3.7")
            calls.clear()
            pull(current)
            self.assertNotIn("/releases/assets/17",calls)
            source["/releases/assets/18"] = ("a"*64).encode("ascii")
            with self.assertRaisesRegex(ValueError,"digest"):
                pull(current)

    def test_first_publication_failure_preserves_existing_website_bytes(self):
        original = b"existing installer"
        source, digest = self.package(3)
        (self.web/service.EXE).write_bytes(original)
        (self.web/service.SUM).write_bytes(b"existing checksum")
        actual_point = service.point
        def interrupt(link, target):
            if link == self.pub/"current" and target == "0.3.7":
                raise OSError("interrupted")
            actual_point(link, target)
        with patch.object(service,"point",interrupt), self.assertRaisesRegex(OSError,"interrupted"):
            service.publish(source,"0.3.7",digest,self.web)
        self.assertEqual((self.web/service.EXE).read_bytes(),original)
        self.assertEqual((self.web/service.SUM).read_bytes(),b"existing checksum")
        self.assertFalse((self.pub/"latest.json").exists())
        service.publish(source,"0.3.7",digest,self.web)
        self.assertEqual((self.web/service.EXE).read_bytes(),source.read_bytes())

    def test_real_signature_retries_conflicts_and_single_pointer(self):
        a, ha = self.package(1)
        b, hb = self.package(2)
        for name in (service.EXE, service.SUM):
            (self.web/name).write_bytes(b"previous legacy download")
        publish = lambda p, v, h: service.publish(p,v,h,self.web)
        first = publish(a,"0.3.6",ha)
        self.assertEqual(publish(a,"0.3.6",ha), first)
        self.assertEqual((self.web/service.EXE).read_bytes(), a.read_bytes())
        with self.assertRaisesRegex(ValueError, "same version"):
            publish(b,"0.3.6",hb)
        with self.assertRaisesRegex(ValueError, "downgrade"):
            publish(b,"0.3.5",hb)
        with self.assertRaisesRegex(ValueError, "mismatch"):
            publish(b,"0.3.7",ha)
        original_point = service.point
        def fault(link, target):
            if link == self.pub/"current" and target == "0.3.7":
                raise OSError("simulated failure before pointer commit")
            original_point(link,target)
        with patch.object(service,"point",fault), self.assertRaises(OSError):
            publish(b,"0.3.7",hb)
        self.assertEqual(json.loads((self.pub/"latest.json").read_bytes()), first)
        self.assertEqual((self.web/service.EXE).read_bytes(), a.read_bytes())
        self.assertEqual(service.expected_sum((self.web/service.SUM).read_text("ascii")), ha)
        latest = publish(b,"0.3.7",hb)
        self.assertEqual(json.loads((self.pub/"latest.json").read_bytes()), latest)
        self.assertEqual((self.pub/"0.3.6"/service.EXE).read_bytes(), a.read_bytes())
        self.assertEqual((self.web/service.EXE).read_bytes(), b.read_bytes())
        self.assertEqual(service.expected_sum((self.web/service.SUM).read_text("ascii")), hb)
        pub, sig = self.root/"verify.pem", self.root/"signature"
        subprocess.run(["openssl","pkey","-in",str(self.key),"-pubout","-out",str(pub)],check=True)
        sig.write_bytes(base64.b64decode(latest["signature"], validate=True))
        preimage = f'FAI-Desktop-Update/1\n0.3.7\n{service.MIN_SIZE}\n{hb}\n'.encode("ascii")
        verified = subprocess.run(["openssl","dgst","-sha256","-verify",str(pub),"-signature",str(sig)],
                                  input=preimage,stdout=subprocess.PIPE,check=True)
        self.assertIn(b"Verified OK",verified.stdout)


if __name__ == "__main__":
    unittest.main()
