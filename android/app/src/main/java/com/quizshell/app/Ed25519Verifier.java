package com.quizshell.app;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;

/**
 * 纯 Java RFC 8032 Ed25519 非对称签名验证器（兼容 Android API 21+，零第三方依赖）。
 * 仅提供公钥验签能力，客户端绝不包含任何签名私钥。
 */
public final class Ed25519Verifier {

    private static final BigInteger P = BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19));
    private static final BigInteger L = BigInteger.ONE.shiftLeft(252)
            .add(new BigInteger("27742317777372353535851937790883648493"));
    private static final BigInteger EIGHT = BigInteger.valueOf(8);
    private static final BigInteger TWO = BigInteger.valueOf(2);
    private static final BigInteger D = modP(BigInteger.valueOf(-121665)
            .multiply(BigInteger.valueOf(121666).modInverse(P)));
    private static final BigInteger D2 = modP(D.shiftLeft(1));
    private static final BigInteger SQRT_M1 = TWO.modPow(P.subtract(BigInteger.ONE).shiftRight(2), P);
    private static final BigInteger EXP_P5_8 = P.subtract(BigInteger.valueOf(5)).shiftRight(3);
    private static final BigInteger[] BASE_POINT;
    private static final BigInteger[] ZERO_POINT = new BigInteger[] {
            BigInteger.ZERO, BigInteger.ONE, BigInteger.ONE, BigInteger.ZERO
    };

    static {
        BigInteger by = modP(BigInteger.valueOf(4).multiply(BigInteger.valueOf(5).modInverse(P)));
        BigInteger y2 = modP(by.multiply(by));
        BigInteger u = modP(y2.subtract(BigInteger.ONE));
        BigInteger v = modP(D.multiply(y2).add(BigInteger.ONE));
        BigInteger v3 = modP(v.multiply(v).multiply(v));
        BigInteger v7 = modP(v3.multiply(v3).multiply(v));
        BigInteger x = modP(u.multiply(v3).multiply(modP(u.multiply(v7)).modPow(EXP_P5_8, P)));
        if (!modP(v.multiply(x).multiply(x)).equals(u)) {
            x = modP(x.multiply(SQRT_M1));
        }
        if (x.testBit(0)) {
            x = modP(x.negate());
        }
        BASE_POINT = new BigInteger[] { x, by, BigInteger.ONE, modP(x.multiply(by)) };
    }

    private Ed25519Verifier() {}

    /**
     * 使用 32 字节原始公钥与 64 字节签名验证 RFC 8032 Ed25519 签名。
     *
     * @param publicKey32 32 字节公钥
     * @param message     原始消息字节
     * @param signature64 64 字节签名
     * @return 验签是否通过
     */
    public static boolean verify(byte[] publicKey32, byte[] message, byte[] signature64) {
        if (publicKey32 == null || publicKey32.length != 32) return false;
        if (signature64 == null || signature64.length != 64) return false;
        if (message == null) message = new byte[0];
        try {
            BigInteger[] pointA = decodePoint(publicKey32);
            if (pointA == null) return false;

            byte[] rBytes = Arrays.copyOfRange(signature64, 0, 32);
            byte[] sBytes = Arrays.copyOfRange(signature64, 32, 64);
            BigInteger[] pointR = decodePoint(rBytes);
            if (pointR == null) return false;

            BigInteger s = fromLittleEndian(sBytes);
            if (s.compareTo(L) >= 0) return false;

            MessageDigest md = MessageDigest.getInstance("SHA-512");
            md.update(rBytes);
            md.update(publicKey32);
            md.update(message);
            byte[] hDigest = md.digest();
            BigInteger k = fromLittleEndian(hDigest).mod(L);

            // 验证 [8][S]B == [8]R + [8][k]A
            BigInteger[] lhs = pointMul(BASE_POINT, EIGHT.multiply(s).mod(L));
            BigInteger[] rhs = pointAdd(pointMul(pointR, EIGHT), pointMul(pointA, EIGHT.multiply(k).mod(L)));
            return pointsEqual(lhs, rhs);
        } catch (Throwable t) {
            return false;
        }
    }

    /**
     * 使用 64 位十六进制公钥和（128 位十六进制或 Base64Url）签名字符串进行验签。
     *
     * @param pubKeyHex    64 位十六进制公钥
     * @param message      待验签原始字节
     * @param sigHexOrB64u 签名字符串（hex 或 base64url）
     * @return 验签是否通过
     */
    public static boolean verifyHex(String pubKeyHex, byte[] message, String sigHexOrB64u) {
        if (pubKeyHex == null || sigHexOrB64u == null) return false;
        byte[] pub = decodeHexStrict(pubKeyHex.trim(), 32);
        if (pub == null) return false;
        String cleanSig = sigHexOrB64u.trim();
        byte[] sig = (cleanSig.length() == 128 && cleanSig.matches("[0-9a-fA-F]+"))
                ? decodeHexStrict(cleanSig, 64)
                : decodeBase64Url(cleanSig);
        if (sig == null || sig.length != 64) return false;
        return verify(pub, message, sig);
    }

    public static boolean verifyUtf8(String pubKeyHex, String messageUtf8, String sigHexOrB64u) {
        byte[] msg = messageUtf8 == null ? new byte[0] : messageUtf8.getBytes(StandardCharsets.UTF_8);
        return verifyHex(pubKeyHex, msg, sigHexOrB64u);
    }

    static byte[] decodeHexStrict(String hex, int expectedLen) {
        if (hex == null || hex.length() != expectedLen * 2) return null;
        byte[] out = new byte[expectedLen];
        for (int i = 0; i < expectedLen; i++) {
            int hi = Character.digit(hex.charAt(i * 2), 16);
            int lo = Character.digit(hex.charAt(i * 2 + 1), 16);
            if (hi < 0 || lo < 0) return null;
            out[i] = (byte) ((hi << 4) | lo);
        }
        return out;
    }

    static byte[] decodeBase64Url(String b64u) {
        if (b64u == null || b64u.isEmpty()) return null;
        try {
            // 纯 Java 解码，兼容 Android API 21~25 与独立 JVM，不依赖 java.util.Base64 (API 26+) 或 android.util.Base64
            String s = b64u.replace('-', '+').replace('_', '/');
            int len = s.length();
            int rem = len % 4;
            if (rem == 1) return null;
            int pad = (rem == 0) ? 0 : (4 - rem);
            int totalChars = len + pad;
            int eqCount = pad;
            if (eqCount == 0) {
                if (len >= 1 && s.charAt(len - 1) == '=') eqCount++;
                if (len >= 2 && s.charAt(len - 2) == '=') eqCount++;
            }
            int outLen = (totalChars / 4) * 3 - eqCount;
            if (outLen < 0) return null;
            byte[] out = new byte[outLen];
            int outIdx = 0;
            for (int i = 0; i < totalChars; i += 4) {
                int c0 = b64CharValue(i < len ? s.charAt(i) : '=');
                int c1 = b64CharValue((i + 1) < len ? s.charAt(i + 1) : '=');
                int c2 = (i + 2) < len ? s.charAt(i + 2) : '=';
                int c3 = (i + 3) < len ? s.charAt(i + 3) : '=';
                if (c0 < 0 || c1 < 0) return null;
                boolean p2 = (c2 == '=');
                boolean p3 = (c3 == '=');
                int v2 = p2 ? 0 : b64CharValue((char) c2);
                int v3 = p3 ? 0 : b64CharValue((char) c3);
                if (v2 < 0 || v3 < 0 || (p2 && !p3)) return null;
                if ((p2 || p3) && i + 4 < totalChars) return null;
                int triple = (c0 << 18) | (c1 << 12) | (v2 << 6) | v3;
                if (outIdx < outLen) out[outIdx++] = (byte) ((triple >> 16) & 0xFF);
                if (!p2 && outIdx < outLen) out[outIdx++] = (byte) ((triple >> 8) & 0xFF);
                if (!p3 && outIdx < outLen) out[outIdx++] = (byte) (triple & 0xFF);
            }
            return outIdx == outLen ? out : null;
        } catch (Throwable t) {
            return null;
        }
    }

    private static int b64CharValue(char ch) {
        if (ch >= 'A' && ch <= 'Z') return ch - 'A';
        if (ch >= 'a' && ch <= 'z') return ch - 'a' + 26;
        if (ch >= '0' && ch <= '9') return ch - '0' + 52;
        if (ch == '+') return 62;
        if (ch == '/') return 63;
        return -1;
    }

    private static BigInteger modP(BigInteger a) {
        BigInteger r = a.mod(P);
        return r.signum() < 0 ? r.add(P) : r;
    }

    private static BigInteger fromLittleEndian(byte[] bytes) {
        byte[] be = new byte[bytes.length];
        for (int i = 0; i < bytes.length; i++) {
            be[i] = bytes[bytes.length - 1 - i];
        }
        return new BigInteger(1, be);
    }

    private static BigInteger[] decodePoint(byte[] enc) {
        if (enc == null || enc.length != 32) return null;
        byte[] copy = Arrays.copyOf(enc, 32);
        int sign = (copy[31] >> 7) & 1;
        copy[31] &= 0x7f;
        BigInteger y = fromLittleEndian(copy);
        if (y.compareTo(P) >= 0) return null;

        BigInteger y2 = modP(y.multiply(y));
        BigInteger u = modP(y2.subtract(BigInteger.ONE));
        BigInteger v = modP(D.multiply(y2).add(BigInteger.ONE));
        BigInteger v3 = modP(v.multiply(v).multiply(v));
        BigInteger v7 = modP(v3.multiply(v3).multiply(v));
        BigInteger x = modP(u.multiply(v3).multiply(modP(u.multiply(v7)).modPow(EXP_P5_8, P)));
        BigInteger vx2 = modP(v.multiply(x).multiply(x));
        if (!vx2.equals(u)) {
            if (vx2.equals(modP(u.negate()))) {
                x = modP(x.multiply(SQRT_M1));
            } else {
                return null;
            }
        }
        if (x.signum() == 0 && sign == 1) return null;
        if ((x.testBit(0) ? 1 : 0) != sign) {
            x = modP(x.negate());
        }
        return new BigInteger[] { x, y, BigInteger.ONE, modP(x.multiply(y)) };
    }

    private static BigInteger[] pointAdd(BigInteger[] p1, BigInteger[] p2) {
        BigInteger a = modP(p1[1].subtract(p1[0]).multiply(p2[1].subtract(p2[0])));
        BigInteger b = modP(p1[1].add(p1[0]).multiply(p2[1].add(p2[0])));
        BigInteger c = modP(p1[3].multiply(D2).multiply(p2[3]));
        BigInteger d = modP(p1[2].multiply(TWO).multiply(p2[2]));
        BigInteger e = modP(b.subtract(a));
        BigInteger f = modP(d.subtract(c));
        BigInteger g = modP(d.add(c));
        BigInteger h = modP(b.add(a));
        return new BigInteger[] { modP(e.multiply(f)), modP(g.multiply(h)), modP(f.multiply(g)), modP(e.multiply(h)) };
    }

    private static BigInteger[] pointDouble(BigInteger[] p1) {
        BigInteger a = modP(p1[0].multiply(p1[0]));
        BigInteger b = modP(p1[1].multiply(p1[1]));
        BigInteger c = modP(TWO.multiply(p1[2]).multiply(p1[2]));
        BigInteger h = modP(a.add(b));
        BigInteger xy = modP(p1[0].add(p1[1]));
        BigInteger e = modP(h.subtract(modP(xy.multiply(xy))));
        BigInteger g = modP(a.subtract(b));
        BigInteger f = modP(c.add(g));
        return new BigInteger[] { modP(e.multiply(f)), modP(g.multiply(h)), modP(f.multiply(g)), modP(e.multiply(h)) };
    }

    private static BigInteger[] pointMul(BigInteger[] p1, BigInteger scalar) {
        BigInteger[] q = ZERO_POINT;
        BigInteger[] n = p1;
        int bitLen = scalar.bitLength();
        for (int i = 0; i < bitLen; i++) {
            if (scalar.testBit(i)) q = pointAdd(q, n);
            n = pointDouble(n);
        }
        return q;
    }

    private static boolean pointsEqual(BigInteger[] p1, BigInteger[] p2) {
        BigInteger x1z2 = modP(p1[0].multiply(p2[2]));
        BigInteger x2z1 = modP(p2[0].multiply(p1[2]));
        BigInteger y1z2 = modP(p1[1].multiply(p2[2]));
        BigInteger y2z1 = modP(p2[1].multiply(p1[2]));
        return x1z2.equals(x2z1) && y1z2.equals(y2z1);
    }
}
