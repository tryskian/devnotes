import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:net';

const reservation = createServer();
reservation.listen(0, '127.0.0.1');
await once(reservation, 'listening');
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
let token = '';
async function request(url, options = {}) {
  return fetch(url, {...options, headers: {...options.headers, Authorization: `Bearer ${token}`}});
}
const origin = `http://127.0.0.1:${port}`;

async function waitForServer() {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const response = await request(`${origin}/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('test server did not become ready');
}

function notePayload(url, note) {
  return {
    url,
    title: 'Temporary test',
    note,
    viewport: { width: 100, height: 100, devicePixelRatio: 1, scrollX: 0, scrollY: 0 },
    selection: {
      type: 'rectangle',
      color: '#111111',
      points: [{ x: 1, y: 1 }, { x: 20, y: 20 }],
      bounds: { left: 1, top: 1, width: 19, height: 19 },
    },
    elements: [],
  };
}

async function createNote(url, note) {
  const response = await request(`${origin}/api/notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(notePayload(url, note)),
  });
  assert.equal(response.status, 201);
  return (await response.json()).note;
}

test('working notes, replies, snapshots, numbering reset, restore, deletion, and page clearing', async (context) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'live-annotation-test-'));
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      ANNOTATION_PORT: String(port),
      ANNOTATION_DATA_DIR: dataDirectory,
    },
    stdio: 'ignore',
  });

  context.after(async () => {
    child.kill();
    await once(child, 'exit');
    await rm(dataDirectory, { recursive: true, force: true });
  });

  await waitForServer();
  token = JSON.parse(await readFile(join(dataDirectory, 'access.json'), 'utf8')).token;
  await request(`${origin}/api/access`, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({origin:'http://127.0.0.1:4331'})});

  const dashboardSource = await (await request(`${origin}/`)).text();
  assert.match(dashboardSource, /id="action-notice"/);
  assert.match(dashboardSource, /confirmActionNotice/);
  assert.match(dashboardSource, /href="http:\/\/127\.0\.0\.1:4349\/">Open Devsigner/);
  assert.doesNotMatch(dashboardSource, /Load Beta 3|Copy Beta 3 loader/);
  assert.match(dashboardSource, /id="workspace-select"/);
  assert.match(dashboardSource, /\/api\/workspaces/);
  assert.doesNotMatch(dashboardSource, /if\(!confirm\(/);

  const clientSource = await (await request(`${origin}/client.js`)).text();
  assert.match(clientSource, /class="notice"/);
  assert.match(clientSource, /confirmNotice\(`Delete note/);
  assert.match(clientSource, /confirmNotice\(`Clear \$\{total\} note/);
  assert.match(clientSource, /function isolateEditorKey/);
  assert.match(clientSource, /workspace:workspace\(\)/);

  const beta3Response = await fetch(`${origin}/beta3.js`, { redirect: 'manual' });
  assert.equal(beta3Response.status, 404);
  assert.equal(beta3Response.headers.get('location'), null);

  const preflightResponse = await request(`${origin}/api/notes/test-note`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://127.0.0.1:4331',
      'Access-Control-Request-Method': 'DELETE',
    },
  });
  assert.equal(preflightResponse.status, 204);
  assert.match(preflightResponse.headers.get('access-control-allow-methods') || '', /DELETE/);
  assert.match(preflightResponse.headers.get('access-control-allow-methods') || '', /PATCH/);

  const defaultPreferences = await (await request(`${origin}/api/preferences`)).json();
  assert.deepEqual(defaultPreferences.preferences, { color: '#111111', tool: 'polygon' });

  const preferenceResponse = await request(`${origin}/api/preferences`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ color: '#f20707', tool: 'text' }),
  });
  assert.equal(preferenceResponse.status, 200);
  const savedPreferences = await preferenceResponse.json();
  assert.deepEqual(savedPreferences.preferences, { color: '#f20707', tool: 'text' });

  const pageA = 'http://127.0.0.1:4331/';
  const pageB = 'http://127.0.0.1:4331/about/';
  const created = await createNote(pageA, 'Temporary deletion test');

  const firstSelection = created.selection;
  const secondSelection = {
    type: 'arrow',
    color: '#02c6f7',
    points: [{ x: 30, y: 30 }, { x: 70, y: 10 }],
    bounds: { left: 30, top: 10, width: 40, height: 20 },
    elements: [],
    pointAnchors: [null, null],
  };
  const groupedResponse = await request(`${origin}/api/notes/${created.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ selections: [firstSelection, secondSelection] }),
  });
  assert.equal(groupedResponse.status, 200);
  const grouped = (await groupedResponse.json()).note;
  assert.equal(grouped.selections.length, 2);
  assert.deepEqual(grouped.selection, firstSelection);
  assert.equal(grouped.selections[1].type, 'arrow');
  assert.equal(grouped.selections[1].color, '#02c6f7');

  const editResponse = await request(`${origin}/api/notes/${created.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note: 'Edited note text' }),
  });
  assert.equal(editResponse.status, 200);
  const edited = (await editResponse.json()).note;
  assert.equal(edited.id, created.id);
  assert.equal(edited.createdAt, created.createdAt);
  assert.deepEqual(edited.selection, created.selection);
  assert.equal(edited.selections.length, 2);
  assert.equal(edited.note, 'Edited note text');
  assert.equal(typeof edited.updatedAt, 'string');

  const replyResponse = await request(`${origin}/api/notes/${created.id}/replies`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ author: 'human', text: 'A first reply' }),
  });
  assert.equal(replyResponse.status, 201);
  const replied = await replyResponse.json();
  assert.equal(replied.note.replies.length, 1);
  assert.equal(replied.note.replies[0].author, 'human');
  assert.equal(replied.note.replies[0].text, 'A first reply');

  const notieReplyResponse = await request(`${origin}/api/notes/${created.id}/replies`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ author: 'notie', text: 'A Notie reply' }),
  });
  assert.equal(notieReplyResponse.status, 201);
  const notieReplied = await notieReplyResponse.json();
  assert.equal(notieReplied.note.replies.length, 2);
  assert.equal(notieReplied.note.replies[1].author, 'notie');
  assert.equal(notieReplied.note.replies[1].text, 'A Notie reply');

  const thumbnailResponse = await request(`${origin}/api/thumbnails`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      noteId: created.id,
      noteNumber: created.number,
      url: pageA,
      width: 1440,
      height: 900,
      viewport: { width: 1440, height: 900, devicePixelRatio: 1 },
      dataUrl: 'data:image/jpeg;base64,dGVzdA==',
    }),
  });
  assert.equal(thumbnailResponse.status, 200);
  const thumbnail = (await thumbnailResponse.json()).thumbnail;
  assert.equal(thumbnail.noteId, created.id);
  assert.equal(thumbnail.selectionCount, 2);
  assert.equal(typeof thumbnail.sourceRevision, 'number');

  const snapshotResponse = await request(`${origin}/api/snapshots`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: 'Before another edit' }),
  });
  assert.equal(snapshotResponse.status, 201);
  const snapshot = (await snapshotResponse.json()).snapshot;
  assert.equal(snapshot.label, 'Before another edit');
  assert.equal(snapshot.noteCount, 1);
  assert.equal(snapshot.pageCount, 1);

  const laterEditResponse = await request(`${origin}/api/notes/${created.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note: 'Changed after snapshot' }),
  });
  assert.equal(laterEditResponse.status, 200);

  const immutableSnapshot = await (await request(`${origin}/api/snapshots/${snapshot.id}`)).json();
  assert.equal(immutableSnapshot.snapshot.notes[0].note, 'Edited note text');
  assert.equal(immutableSnapshot.snapshot.notes[0].replies.length, 2);
  assert.equal(immutableSnapshot.snapshot.notes[0].selections.length, 2);
  assert.deepEqual(immutableSnapshot.snapshot.preferences, { color: '#f20707', tool: 'text' });
  assert.equal(immutableSnapshot.snapshot.thumbnails[0].dataUrl, 'data:image/jpeg;base64,dGVzdA==');

  const restoreResponse = await request(`${origin}/api/snapshots/${snapshot.id}/restore`, { method: 'POST' });
  assert.equal(restoreResponse.status, 200);
  const restored = await restoreResponse.json();
  assert.equal(restored.restored.id, snapshot.id);
  assert.equal(restored.safetySnapshot.reason, 'before-restore');

  const restoredNotes = await (await request(`${origin}/api/notes`)).json();
  assert.equal(restoredNotes.notes[0].note, 'Edited note text');
  assert.equal(restoredNotes.notes[0].replies[0].text, 'A first reply');
  assert.equal(restoredNotes.notes[0].replies[1].text, 'A Notie reply');
  assert.equal(restoredNotes.notes[0].selections[1].type, 'arrow');
  const restoredThumbnails = await (await request(`${origin}/api/thumbnails`)).json();
  assert.equal(restoredThumbnails.thumbnails[0].noteId, created.id);

  const snapshotsAfterRestore = await (await request(`${origin}/api/snapshots`)).json();
  assert.equal(snapshotsAfterRestore.snapshots.length, 2);

  const workingNotebook = await (await request(`${origin}/api/notebook`)).json();
  assert.equal(workingNotebook.notebook.noteCount, 1);
  assert.equal(workingNotebook.notebook.pageCount, 1);
  assert.equal(typeof workingNotebook.notebook.revision, 'number');

  const deleteResponse = await request(`${origin}/api/notes/${created.id}`, { method: 'DELETE' });
  assert.equal(deleteResponse.status, 200);
  const deleted = await deleteResponse.json();
  assert.equal(deleted.permanent, true);
  assert.equal(deleted.note.id, created.id);

  const visible = await (await request(`${origin}/api/notes`)).json();
  assert.deepEqual(visible.notes, []);
  const thumbnailsAfterDelete = await (await request(`${origin}/api/thumbnails`)).json();
  assert.deepEqual(thumbnailsAfterDelete.thumbnails, []);

  const secondDelete = await request(`${origin}/api/notes/${created.id}`, { method: 'DELETE' });
  assert.equal(secondDelete.status, 404);

  const pageANoteOne = await createNote(pageA, 'Page A note one');
  const pageANoteTwo = await createNote(pageA, 'Page A note two');
  assert.equal(pageANoteOne.number, 2);
  assert.equal(pageANoteTwo.number, 3);
  const textPayload = notePayload(pageA, 'Page A text note');
  textPayload.selection = {
    type: 'text',
    color: '#f20707',
    quote: 'Selected live text',
    rects: [{ left: 10, top: 10, width: 100, height: 20 }],
    points: [{ x: 10, y: 10 }, { x: 110, y: 30 }],
    bounds: { left: 10, top: 10, width: 100, height: 20 },
    range: { startPath: [0], startOffset: 0, endPath: [0], endOffset: 18, prefix: '', suffix: '' },
  };
  const textCreateResponse = await request(`${origin}/api/notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(textPayload),
  });
  assert.equal(textCreateResponse.status, 201);
  const pageATextNote = (await textCreateResponse.json()).note;
  assert.equal(pageATextNote.number, 4);
  const pageBNote = await createNote(pageB, 'Page B note');
  assert.equal(pageBNote.number, 1);

  const pageC = 'https://small-systems-playground.sleek-titan-2669.chatgpt.site/';
  const pageCNote = await createNote(pageC, 'External project note');
  assert.equal(pageCNote.number, 1);
  assert.equal(pageCNote.workspace, 'https://small-systems-playground.sleek-titan-2669.chatgpt.site');

  const workspaces = await (await request(`${origin}/api/workspaces`)).json();
  assert.deepEqual(workspaces.workspaces.map((item) => item.workspace).sort(), [
    'http://127.0.0.1:4331',
    'https://small-systems-playground.sleek-titan-2669.chatgpt.site',
  ]);
  const externalNotebook = await (await request(`${origin}/api/notebook?workspace=${encodeURIComponent(pageC)}`)).json();
  assert.equal(externalNotebook.notebook.workspace, 'https://small-systems-playground.sleek-titan-2669.chatgpt.site');
  assert.equal(externalNotebook.notebook.noteCount, 1);
  assert.equal(externalNotebook.notebook.pageCount, 1);
  assert.deepEqual(externalNotebook.notebook.pages.map((page) => page.url), [pageC]);
  const portfolioNotebook = await (await request(`${origin}/api/notebook?workspace=${encodeURIComponent(pageA)}`)).json();
  assert.equal(portfolioNotebook.notebook.noteCount, 4);
  assert.ok(portfolioNotebook.notebook.pages.every((page) => page.url.startsWith('http://127.0.0.1:4331/')));

  const siteSnapshotResponse = await request(`${origin}/api/snapshots`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: 'External site only', workspace: pageC }),
  });
  assert.equal(siteSnapshotResponse.status, 201);
  const siteSnapshot = (await siteSnapshotResponse.json()).snapshot;
  assert.equal(siteSnapshot.workspace, 'https://small-systems-playground.sleek-titan-2669.chatgpt.site');
  const scopedSnapshots = await (await request(`${origin}/api/snapshots?workspace=${encodeURIComponent(pageC)}`)).json();
  assert.deepEqual(scopedSnapshots.snapshots.map((item) => item.id), [siteSnapshot.id]);

  const externalEditResponse = await request(`${origin}/api/notes/${pageCNote.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note: 'Changed external note' }),
  });
  assert.equal(externalEditResponse.status, 200);
  const scopedRestoreResponse = await request(`${origin}/api/snapshots/${siteSnapshot.id}/restore`, { method: 'POST' });
  assert.equal(scopedRestoreResponse.status, 200);
  const restoredExternal = await (await request(`${origin}/api/notes?url=${encodeURIComponent(pageC)}`)).json();
  assert.equal(restoredExternal.notes[0].note, 'External project note');
  const portfolioAfterScopedRestore = await (await request(`${origin}/api/notebook?workspace=${encodeURIComponent(pageA)}`)).json();
  assert.equal(portfolioAfterScopedRestore.notebook.noteCount, 4);

  const pageAThumbnailResponse = await request(`${origin}/api/thumbnails`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      noteId: pageANoteOne.id,
      noteNumber: pageANoteOne.number,
      url: pageA,
      width: 1440,
      height: 900,
      dataUrl: 'data:image/jpeg;base64,dGVzdA==',
    }),
  });
  assert.equal(pageAThumbnailResponse.status, 200);

  const resetResponse = await request(`${origin}/api/pages/reset-numbering`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: pageA }),
  });
  assert.equal(resetResponse.status, 200);
  const reset = await resetResponse.json();
  assert.equal(reset.noteCount, 3);
  assert.equal(reset.nextNoteNumber, 4);
  assert.equal(reset.snapshot.reason, 'before-numbering-reset');

  const renumberedPageA = await (await request(`${origin}/api/notes?url=${encodeURIComponent(pageA)}`)).json();
  assert.deepEqual(renumberedPageA.notes.map((note) => note.id), [pageANoteOne.id, pageANoteTwo.id, pageATextNote.id]);
  assert.deepEqual(renumberedPageA.notes.map((note) => note.number), [1, 2, 3]);
  const thumbnailsAfterReset = await (await request(`${origin}/api/thumbnails`)).json();
  assert.deepEqual(thumbnailsAfterReset.thumbnails, []);

  const postResetNote = await createNote(pageA, 'Page A note after reset');
  assert.equal(postResetNote.number, 4);

  const notebookWithPages = await (await request(`${origin}/api/notebook`)).json();
  const pageASummary = notebookWithPages.notebook.pages.find((page) => page.url === pageA);
  const pageBSummary = notebookWithPages.notebook.pages.find((page) => page.url === pageB);
  assert.equal(pageASummary.nextNoteNumber, 5);
  assert.equal(pageBSummary.nextNoteNumber, 2);

  const clearResponse = await request(`${origin}/api/notes?url=${encodeURIComponent(pageA)}`, { method: 'DELETE' });
  assert.equal(clearResponse.status, 200);
  const cleared = await clearResponse.json();
  assert.equal(cleared.deletedCount, 4);
  assert.equal(cleared.pageUrl, pageA);
  assert.equal(cleared.permanent, true);

  const pageANotes = await (await request(`${origin}/api/notes?url=${encodeURIComponent(pageA)}`)).json();
  assert.deepEqual(pageANotes.notes, []);

  const pageBNotes = await (await request(`${origin}/api/notes?url=${encodeURIComponent(pageB)}`)).json();
  assert.equal(pageBNotes.notes.length, 1);
  assert.equal(pageBNotes.notes[0].id, pageBNote.id);

  const clearWithoutPage = await request(`${origin}/api/notes`, { method: 'DELETE' });
  assert.equal(clearWithoutPage.status, 422);

  const fileUrl = 'file:///tmp/legacy-devnotes-fixture.html';
  const legacyNote = await createNote(fileUrl, 'Legacy local-file note');
  const workspaceResponse = await request(`${origin}/api/workspaces`);
  assert.equal(workspaceResponse.status, 200);
  assert.ok((await workspaceResponse.json()).workspaces.every(({ workspace }) => /^https?:\/\//.test(workspace)));
  const allSites = await (await request(`${origin}/api/notebook`)).json();
  assert.ok(allSites.notebook.pages.some(({ url }) => url === fileUrl));
  const legacyNotes = await (await request(`${origin}/api/notes?url=${encodeURIComponent(fileUrl)}`)).json();
  assert.equal(legacyNotes.notes[0].id, legacyNote.id);
});
