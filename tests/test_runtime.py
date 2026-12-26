# -*- coding: utf-8 -*-
import os, sys, json, time, threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives import padding
import webview

ROOT = r"D:\quizshell"
# 测试读取已安装的目录或 build 目录
WWW = os.path.join(ROOT, "build_haida_desktop", "www")
INTERNAL = os.path.join(ROOT, "build_haida_desktop", "internal_data", "app_data.bin")

print("WWW dir exists:", os.path.exists(WWW))
print("INTERNAL exists:", os.path.exists(INTERNAL))
