/* 生成固定的扩展公钥，写进 manifest.json 的 key 字段。
 *
 * 作用：解压加载的扩展 ID 由公钥哈希决定，于是每次加载 ID 都一样，
 * 设置项、E2E 测试、chrome-extension:// 页面地址都可复现。
 * 不写 key 时 Chrome 用「扩展绝对路径」算 ID，换个目录 ID 就变了。
 *
 * 用法：node tools/make-key.js            # 已存在则只打印 ID
 *       node tools/make-key.js --force    # 重新生成
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MANIFEST = path.join(ROOT, 'manifest.json');
const KEY_FILE = path.join(ROOT, 'tools', '.extension-key.pem');

/** Chrome 的规则：公钥 DER 的 SHA-256 取前 16 字节，每字节拆成两个 a–p 字母 */
function idFromPublicKey(der) {
  const hash = crypto.createHash('sha256').update(der).digest();
  return [...hash.subarray(0, 16)]
    .map((b) => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15)))
    .join('');
}

function ensureKey(force) {
  if (fs.existsSync(KEY_FILE) && !force) return fs.readFileSync(KEY_FILE, 'utf8');
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  fs.writeFileSync(KEY_FILE, privateKey);
  return privateKey;
}

function publicKeyDer(privatePem) {
  const pub = crypto.createPublicKey(privatePem);
  return pub.export({ type: 'spki', format: 'der' });
}

function main() {
  const force = process.argv.includes('--force');
  const priv = ensureKey(force);
  const der = publicKeyDer(priv);
  const id = idFromPublicKey(der);
  const key = der.toString('base64');

  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  if (manifest.key !== key) {
    manifest.key = key;
    fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
    console.log('已写入 manifest.json 的 key 字段');
  }
  console.log('扩展 ID:', id);
}

module.exports = { idFromPublicKey, publicKeyDer };

if (require.main === module) main();
