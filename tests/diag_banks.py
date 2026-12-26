# -*- coding: utf-8 -*-
import os, io, zipfile, json, re
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives import padding

KEY_V3 = b"Qzbk_secure_2026"

def decrypt_v3(data):
    iv, ct = data[8:24], data[24:]
    c = Cipher(algorithms.AES(KEY_V3), modes.CBC(iv))
    dec = c.decryptor()
    p = dec.update(ct) + dec.finalize()
    unp = padding.PKCS7(128).unpadder()
    return unp.update(p) + unp.finalize()

for fn in ["第三版-三管轮-船舶辅机（海事海大版）.bank", "第三版-三管轮-轮机英语（海事海大版）.bank"]:
    path = os.path.join(r"d:\quizshell\converted", fn)
    with open(path, "rb") as f:
        plain = decrypt_v3(f.read())
    zf = zipfile.ZipFile(io.BytesIO(plain))
    bj = json.loads(zf.read("bank.json").decode("utf-8"))
    namelist = set(n.lower().replace("\\", "/") for n in zf.namelist())
    basenames = set(os.path.basename(n).lower() for n in zf.namelist())
    
    total_refs = 0
    missing = 0
    for q in bj["questions"]:
        for text in [q.get("question", ""), q.get("analysis", "")]:
            matches = re.findall(r'<img[^>]+src=[\'\"]([^\'\"?#]+)', text or "", re.I)
            for m in matches:
                total_refs += 1
                clean = m.strip().lstrip("./").lower().replace("\\", "/")
                if clean not in namelist and os.path.basename(clean) not in basenames:
                    missing += 1
    print(fn, "-> Questions:", len(bj["questions"]), "Image refs:", total_refs, "Missing images:", missing)
