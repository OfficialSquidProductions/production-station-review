'use strict';
const {_electron:electron,expect}=require('playwright/test');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const expectedVersion=require('./electron-builder-public.json').extraMetadata.version;
(async()=>{
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'production-station-release-test-'));
 const appRoot=path.resolve(process.argv[2]||'../build/station-smoke/Production Station.app');
 const executablePath=path.join(appRoot,'Contents/MacOS/Production Station');
 const app=await electron.launch({executablePath,env:{...process.env,HOME:home,CFFIXED_USER_HOME:home},timeout:30000});
 try{
  const page=await app.firstWindow();
  await expect(page.locator('#save-status')).toHaveText('✓ Saved',{timeout:15000});
  await expect(page.locator('.brand-title')).toHaveText(/PRODUCTION\s*STATION/);
  const meta=await app.evaluate(({app,Menu})=>({name:app.getName(),version:app.getVersion(),data:app.getPath('userData'),update:Menu.getApplicationMenu().items[0].submenu.items.find(i=>i.label==='Check for Updates…')?.enabled}));
  assert.equal(meta.name,'Production Station');assert.equal(meta.version,expectedVersion);
  assert((await fs.realpath(meta.data)).startsWith(await fs.realpath(home)+path.sep),'Refusing to create a fixture outside the isolated home.');
  assert.equal(meta.update,true,'Native Sparkle menu must be enabled after startup.');
  const title='Packaging smoke test only';
  await page.locator('#new-open').click();
  await page.locator('[data-field="modal-value"]').fill(title);
  await page.locator('#modal-ok').click();
  await page.locator('#import-open').click();
  await page.locator('#paste-script').fill('INT. STUDIO - DAY #1#\n\nA lamp switches on.\n\nEXT. FIELD - NIGHT #2#\n\nClouds gather.');
  await page.locator('#import-submit').click();await expect(page.locator('#scene-picker option')).toHaveCount(2);
  assert.equal(await page.evaluate(()=>window.slateDesktop.prepareForUpdate()),true);
  await page.locator('[data-call-view="production"]').click();
  await expect(page.locator('[data-call-view="production"]')).toHaveAttribute('aria-current','page');
  const sheet=app.windows().find(w=>w.url().startsWith('callsheet:'));
  assert(sheet,'Production Info route opened the packaged call-sheet view.');
  console.log('PASS: packaged startup, isolated data, Production Station branding, enabled Sparkle menu, screenplay import, flush gate, call-sheet view.');
 } finally {await app.close();await fs.rm(home,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
