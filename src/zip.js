'use strict';
// Jednoduchý ZIP bez kompresie (PDF sú už skomprimované) – bez externých knižníc.
// Názvy súborov sú v UTF-8 (príznak 0x0800), takže diakritika funguje aj vo Windows.

const CRC_TABULKA = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABULKA[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosCas(d) {
  return {
    cas: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    datum: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

// subory: [{ nazov: 'priečinok/súbor.pdf', data: Buffer }]
function vytvorZip(subory, kedy = new Date()) {
  const { cas, datum } = dosCas(kedy);
  const casti = [], centralny = [];
  let posun = 0;
  for (const s of subory) {
    const meno = Buffer.from(s.nazov, 'utf8');
    const data = s.data, crc = crc32(data);
    const lokalna = Buffer.alloc(30);
    lokalna.writeUInt32LE(0x04034b50, 0);
    lokalna.writeUInt16LE(20, 4);
    lokalna.writeUInt16LE(0x0800, 6);
    lokalna.writeUInt16LE(0, 8);
    lokalna.writeUInt16LE(cas, 10);
    lokalna.writeUInt16LE(datum, 12);
    lokalna.writeUInt32LE(crc, 14);
    lokalna.writeUInt32LE(data.length, 18);
    lokalna.writeUInt32LE(data.length, 22);
    lokalna.writeUInt16LE(meno.length, 26);
    lokalna.writeUInt16LE(0, 28);
    casti.push(lokalna, meno, data);

    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(0, 10);
    c.writeUInt16LE(cas, 12);
    c.writeUInt16LE(datum, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(meno.length, 28);
    c.writeUInt32LE(posun, 42);
    centralny.push(c, meno);
    posun += 30 + meno.length + data.length;
  }
  const velkostC = centralny.reduce((s, b) => s + b.length, 0);
  const koniec = Buffer.alloc(22);
  koniec.writeUInt32LE(0x06054b50, 0);
  koniec.writeUInt16LE(subory.length, 8);
  koniec.writeUInt16LE(subory.length, 10);
  koniec.writeUInt32LE(velkostC, 12);
  koniec.writeUInt32LE(posun, 16);
  return Buffer.concat([...casti, ...centralny, koniec]);
}

module.exports = { vytvorZip, crc32 };
