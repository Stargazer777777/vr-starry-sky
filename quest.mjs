// Opt-in HTTPS preview. No persistent certificate, public tunnel or firewall changes.
import {networkInterfaces} from 'node:os';
import {spawnSync} from 'node:child_process';
import {X509Certificate} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {serve} from './server.mjs';

export function lanAddresses() {
  return Object.values(networkInterfaces()).flat()
    .filter(i => i.family === 'IPv4' && !i.internal &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address))
    .map(i => i.address);
}

export function temporaryCertificate(addresses) {
  const args = ['req','-config','-','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=Starry Sky Preview',
    '-addext','subjectAltName=' + addresses.map(ip => 'IP:' + ip).join(','),
    '-addext','basicConstraints=critical,CA:FALSE',
    '-addext','extendedKeyUsage=serverAuth','-keyout','-','-out','-'];
  const candidates = ['openssl'];
  if (process.platform === 'win32') {
    candidates.push('C:/Program Files/Git/usr/bin/openssl.exe',
      'C:/ProgramData/anaconda3/Library/bin/openssl.exe');
  }
  for (const exe of candidates) {
    const result = spawnSync(exe, args, {
      windowsHide:true, encoding:'utf8', input:'[req]\ndistinguished_name=dn\n[dn]\n',
    });
    if (result.status !== 0) continue;
    const cert = result.stdout.match(/-----BEGIN CERTIFICATE-----[^]+?-----END CERTIFICATE-----/)?.[0];
    const key = result.stdout.match(/-----BEGIN (?:RSA )?PRIVATE KEY-----[^]+?-----END (?:RSA )?PRIVATE KEY-----/)?.[0];
    if (cert && key) return {cert,key};
  }
  throw Error('需要 OpenSSL 1.1.1 或更高版本。也可以用 node server.mjs 配合 USB 端口转发。');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8788);
  const ips = lanAddresses();
  const selected = process.argv[2];
  try {
    if (selected && ![...ips,'127.0.0.1'].includes(selected)) throw Error('请选择本机的局域网 IPv4 地址。');
    const addresses = selected ? [selected] : ips;
    if (!addresses.length) throw Error('未找到局域网地址，请确认电脑和头显已连接同一 Wi-Fi。');
    const tls = temporaryCertificate(addresses);
    console.log('星野 · 头显局域网预览\n仅在可信局域网使用。按 Ctrl+C 停止。');
    console.log('本次临时自签名证书 SHA-256 指纹\n' + new X509Certificate(tls.cert).fingerprint256);
    console.log('在支持 WebXR 的头显浏览器打开与头显同网段的地址');
    for (const ip of addresses) {
      serve(port,ip,tls)
        .on('listening', () => console.log('https://' + ip + ':' + port + '/'))
        .on('error', e => {console.error(ip, e.message);process.exitCode=1;});
    }
  } catch(error) { console.error(error.message);process.exitCode=1; }
}
