'use strict';
const fs = require('node:fs/promises');
const net = require('node:net');

async function main() {
  const [kind, file] = process.argv.slice(2);
  const text = await fs.readFile(file, 'utf8');
  const response = await new Promise((resolve, reject) => {
    const connection = net.createConnection(process.env.IDEA_HABITS_EDITOR_SOCKET);
    connection.setEncoding('utf8');
    let data = '';
    connection.on('connect', () => connection.end(JSON.stringify([kind, text])));
    connection.on('data', chunk => { data += chunk; });
    connection.on('error', reject);
    connection.on('end', () => resolve(data));
  });
  const result = JSON.parse(response);
  if (typeof result.text !== 'string') { process.exitCode = 1; return; }
  await fs.writeFile(file, result.text.endsWith('\n') ? result.text : `${result.text}\n`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
