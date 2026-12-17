import {cwd} from 'node:process';
import {join, relative, resolve, sep} from 'node:path';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {test, stub} from 'supertape';
import {serveOnce} from 'serve-once';
import {restafary} from '../server/restafary.js';

const {request} = serveOnce(restafary);

async function withFiles(run) {
    const dir = await mkdtemp(resolve('.restafary-delete-'));
    const root = join(dir, 'root');
    const options = {
        root: relative(cwd(), root),
    };

    try {
        await mkdir(join(root, 'folder'), {
            recursive: true,
        });
        await writeFile(join(root, 'a'), 'first');
        await writeFile(join(root, 'b'), 'second');
        await writeFile(join(root, 'folder', 'nested'), 'third');
        await writeFile(join(dir, 'outside'), 'outside root');
        await run({dir, root, options});
    } finally {
        await rm(dir, {
            recursive: true,
            force: true,
        });
    }
}

test('restafary: delete: no fs', async (t) => {
    const options = {
        root: '/tmp',
    };
    
    const {body} = await request('delete', '/123', {
        options,
    });
    
    t.match(body, 'Cannot DELETE /123', 'should return error message');
    t.end();
});

test('restafary: delete: path: ENOENT', async (t) => {
    const root = `/${Math.random()}`;
    
    const options = {
        root,
    };
    
    const {body} = await request.delete('/fs', {
        options,
    });
    
    const expected = `ENOENT: no such file or directory`;
    
    t.match(body, RegExp(expected), 'should return error message');
    t.end();
});

test('restafary: delete: files: parse error', async (t) => {
    const root = `/${Math.random()}`;
    const body = '{a: b}';
    
    const options = {
        root,
    };
    
    const res = await request.delete('/fs?files', {
        options,
        body,
    });
    
    const expected = 'xpected';
    
    t.match(res.body, expected, 'should return error message');
    t.end();
});

test('restafary: delete: hook: single item', async (t) => {
    await withFiles(async ({dir, root, options}) => {
        const source = join(root, 'a');
        const destination = join(dir, 'a');
        const remove = stub((path) => rename(path, destination));
        const {status} = await request.delete('/fs/a', {
            options: {
                ...options,
                remove,
            },
        });

        t.deepEqual({
            status,
            calls: remove.args,
            sourceExists: existsSync(source),
            content: await readFile(destination, 'utf8'),
        }, {
            status: 200,
            calls: [[source]],
            sourceExists: false,
            content: 'first',
        });
    });

    t.end();
});

test('restafary: delete: hook: files', async (t) => {
    await withFiles(async ({dir, root, options}) => {
        const names = ['a', 'folder'];
        const remove = stub(async (path, names) => {
            for (const name of names)
                await rename(join(path, name), join(dir, name));
        });
        const {status} = await request.delete('/fs?files', {
            options: {
                ...options,
                remove,
            },
            body: JSON.stringify(names),
        });

        t.deepEqual({
            status,
            calls: remove.args,
            fileExists: existsSync(join(root, 'a')),
            folderExists: existsSync(join(root, 'folder')),
            unselectedExists: existsSync(join(root, 'b')),
            content: await readFile(join(dir, 'folder', 'nested'), 'utf8'),
        }, {
            status: 200,
            calls: [[root + sep, names]],
            fileExists: false,
            folderExists: false,
            unselectedExists: true,
            content: 'third',
        });
    });

    t.end();
});

test('restafary: delete: hook: rejects invalid files before calling hook', async (t) => {
    await withFiles(async ({dir, root, options}) => {
        const remove = stub();
        const bodies = [
            '{',
            JSON.stringify({name: 'a'}),
            JSON.stringify(['a', 'folder/nested']),
            JSON.stringify(['a', 'folder\\nested']),
            JSON.stringify(['a', '..']),
            JSON.stringify(['a', join(dir, 'outside')]),
        ];

        const statuses = [];

        for (const body of bodies) {
            const {status} = await request.delete('/fs?files', {
                options: {
                    ...options,
                    remove,
                },
                body,
            });

            statuses.push(status);
        }

        t.deepEqual({
            statuses,
            calls: remove.args,
            sourceExists: existsSync(join(root, 'a')),
        }, {
            statuses: [404, 404, 404, 404, 404, 404],
            calls: [],
            sourceExists: true,
        });
    });

    t.end();
});

test('restafary: delete: without hook rejects names outside root', async (t) => {
    await withFiles(async ({dir, root, options}) => {
        const outside = join(dir, 'outside');
        const statuses = [];

        for (const name of ['../outside', outside]) {
            const {status} = await request.delete('/fs?files', {
                options,
                body: JSON.stringify(['a', name]),
            });

            statuses.push(status);
        }

        t.deepEqual({
            statuses,
            sourceExists: existsSync(join(root, 'a')),
            outsideExists: existsSync(outside),
        }, {
            statuses: [404, 404],
            sourceExists: true,
            outsideExists: true,
        });
    });

    t.end();
});

test('restafary: delete: hook: rejects paths beyond root', async (t) => {
    await withFiles(async ({options}) => {
        const remove = stub();
        const {status, body} = await request.delete('/fs/..%2fother', {
            options: {
                ...options,
                remove,
            },
        });

        t.deepEqual({
            status,
            beyondRoot: body.includes('beyond root'),
            calls: remove.args,
        }, {
            status: 404,
            beyondRoot: true,
            calls: [],
        });
    });

    t.end();
});

test('restafary: delete: hook: returns errors and keeps source', async (t) => {
    await withFiles(async ({root, options}) => {
        const message = 'could not move file';
        const remove = stub().rejects(Error(message));
        const {status, body} = await request.delete('/fs/a', {
            options: {
                ...options,
                remove,
            },
        });

        t.deepEqual({
            status,
            body,
            sourceExists: existsSync(join(root, 'a')),
        }, {
            status: 404,
            body: message,
            sourceExists: true,
        });
    });

    t.end();
});

test('restafary: delete: without hook removes a single file', async (t) => {
    await withFiles(async ({root, options}) => {
        const {status} = await request.delete('/fs/a', {options});

        t.deepEqual({
            status,
            sourceExists: existsSync(join(root, 'a')),
        }, {
            status: 200,
            sourceExists: false,
        });
    });

    t.end();
});

test('restafary: delete: without hook removes only selected items', async (t) => {
    await withFiles(async ({root, options}) => {
        const {status} = await request.delete('/fs?files', {
            options,
            body: JSON.stringify(['a', 'folder']),
        });

        t.deepEqual({
            status,
            fileExists: existsSync(join(root, 'a')),
            folderExists: existsSync(join(root, 'folder')),
            unselectedExists: existsSync(join(root, 'b')),
        }, {
            status: 200,
            fileExists: false,
            folderExists: false,
            unselectedExists: true,
        });
    });

    t.end();
});
