'use strict';

const {constants,promises:fs} = require('node:fs');
const path = require('node:path');
const {createHash,randomBytes} = require('node:crypto');
const {MAX_ATTACHMENTS,MAX_AUTOMATIC_ATTACHMENT_BYTES} = require('./collab-project-sync.cjs');

const WINDOWS_DEVICE = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])$/i;
const TRAILING_DOTS_SPACES = /[. ]+$/;
const COPY_EXISTS = 'Choose a new name to keep the existing file unchanged.';

function portableCopyName(name) {
  const clean = name.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g,'_').replace(TRAILING_DOTS_SPACES,'');
  const stem = clean.split('.',1)[0].replace(/ +$/,'');
  return WINDOWS_DEVICE.test(stem) ? '_'+clean : clean || 'Reference file';
}

function copyNameKey(name) {
  return name.replace(TRAILING_DOTS_SPACES,'').normalize('NFC').toUpperCase().normalize('NFC');
}

async function suggestedCopyPath(directory,name) {
  const names = await fs.readdir(directory).catch(() => []);
  const occupied = new Set(names.map(copyNameKey));
  const extension = path.extname(name), stem = path.basename(name,extension);
  let suggested = name;
  for (let suffix = 2; occupied.has(copyNameKey(suggested)); suffix++) {
    suggested = `${stem} (${suffix})${extension}`;
  }
  return path.join(directory,suggested);
}

async function saveSharedFileCopy({directory,name,bytes,showSaveDialog,platform = process.platform}) {
  const defaultPath = await suggestedCopyPath(directory,portableCopyName(name));
  const {canceled,filePath} = await showSaveDialog({title:'Save a separate copy of the shared file',defaultPath});
  if (canceled || !filePath) return;

  const filename = path.basename(filePath);
  if (platform === 'win32' && filename !== portableCopyName(filename)) {
    throw new Error('Choose a Windows file name without reserved names, special characters, or a final dot or space.');
  }
  // Compare portable names even on a volume that permits both spellings.
  const key = copyNameKey(filename);
  const names = await fs.readdir(path.dirname(filePath)).catch(() => {
    throw new Error('The destination folder could not be read. Choose another folder.');
  });
  if (names.some(name => copyNameKey(name) === key)) throw new Error(COPY_EXISTS);

  let output;
  try {
    output = await fs.open(filePath,'wx',0o600);
    await output.writeFile(bytes);
    await output.sync();
  } catch (error) {
    if (output) {
      await output.close().catch(() => {});
      output = undefined;
      await fs.unlink(filePath).catch(() => {});
    }
    if (error.code === 'EEXIST') throw new Error(COPY_EXISTS);
    throw new Error('The separate copy could not be saved.');
  } finally {await output?.close();}
}

function createSharedFileSelection({privateDirectory}) {
  const choices = new Map();

  async function prepare(id, source, unchangedPath = false) {
    const [filename,privateRoot] = await Promise.all([fs.realpath(source),fs.realpath(privateDirectory)]);
    if (unchangedPath && filename !== source) throw new Error('Choose the reference file again after it moves.');
    const relative = path.relative(privateRoot,filename);
    if (relative === '' || (relative !== '..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative))) {
      throw new Error('Choose a shareable reference file outside Production Station’s private data.');
    }
    let opened;
    try {
      opened = await fs.open(filename,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
      const st = await opened.stat();
      if (!st.isFile() || st.size > MAX_AUTOMATIC_ATTACHMENT_BYTES) {
        throw new Error('Choose a reference file under 1 MiB for this test build.');
      }
      const contents = Buffer.alloc(st.size);
      let offset = 0;
      while (offset < contents.length) {
        const {bytesRead} = await opened.read(contents,offset,contents.length-offset,offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      const final = await opened.stat();
      if (offset !== st.size || final.size !== st.size || final.mtimeMs !== st.mtimeMs || final.ctimeMs !== st.ctimeMs) {
        throw new Error('The selected file changed while it was being read. Choose it again.');
      }
      const name = path.basename(filename);
      if (!name || name.length>160 || /[\\\u0000-\u001f\u007f]/.test(name)) throw new Error('Use a shorter reference file name.');
      return {filename,contents,entry:{id,name,bytes:contents.length,sha256:createHash('sha256').update(contents).digest('hex')}};
    } finally { await opened?.close(); }
  }

  return {
    async set(id, filename, active) {
      if (id !== undefined && !choices.has(id)) throw new Error('This file is outside the shared selection.');
      if (id === undefined && choices.size >= MAX_ATTACHMENTS) throw new Error('Remove a shared file before adding another.');
      const key = id ?? randomBytes(16).toString('hex'), previous = choices.get(key);
      const selected = await prepare(key,filename);
      if (active() && choices.get(key) === previous) choices.set(key,selected);
    },
    async refresh(active) {
      for (const [id,previous] of choices) {
        if (!active()) return;
        try {
          const selected = await prepare(id,previous.filename,true);
          if (active() && choices.get(id) === previous) choices.set(id,selected);
        } catch {
          // A file outside the original selection needs another explicit choice.
          if (active() && choices.get(id) === previous) choices.delete(id);
        }
      }
    },
    remove:id => choices.delete(id),
    clear:() => choices.clear(),
    files:() => [...choices.values()].map(file => file.entry),
    snapshot:() => ({files:[...choices.values()].map(file => file.entry),
      contents:new Map([...choices].map(([id,file])=>[id,file.contents]))}),
  };
}

module.exports = {createSharedFileSelection,saveSharedFileCopy};
