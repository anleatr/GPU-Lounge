import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// 隔离夹具使用独立随机密钥，不访问开发机的凭据存储。
export function testSecretProtector() {
  const key = randomBytes(32);
  return {
    available: true, method: 'isolated AES test', writes: 0,
    protect(plain) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      this.writes++;
      return { data: data.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
    },
    unprotect(sealed) {
      const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
      cipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
      return Buffer.concat([cipher.update(Buffer.from(sealed.data, 'base64')), cipher.final()]).toString('utf8');
    },
  };
}
