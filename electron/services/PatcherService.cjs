const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const BLACKLISTED_KEYS = new Set([
    'se', 'bgm', 'bgs', 'me',
    'animation1Name', 'animation2Name', 'battlerName',
    'characterName', 'faceName', 'motion',
    'overlay1Name', 'overlay2Name', 'tileset',
    'parallaxName', 'battleback1Name', 'battleback2Name',
    'script', 'url'
]);

/**
 * Service for applying and rolling back translation patches (.patch.json.gz / .patch.json)
 */
class PatcherService {
    /**
     * Parse path string like "events[15].pages[0].list[2].parameters[0]" or "[10].name"
     */
    static parsePath(pathStr) {
        const tokens = [];
        const re = /([^\.\[\]]+)|\[(\d+)\]/g;
        let match;
        while ((match = re.exec(pathStr)) !== null) {
            if (match[2] !== undefined) {
                tokens.push(parseInt(match[2], 10));
            } else if (match[1] !== undefined) {
                tokens.push(match[1]);
            }
        }
        return tokens;
    }

    /**
     * Safely mutate an object at given tokens path if source text matches or is expected
     */
    static setPathValue(obj, tokens, value, expectedSource) {
        if (!obj || !tokens || tokens.length === 0) return false;
        let curr = obj;
        for (let i = 0; i < tokens.length - 1; i++) {
            const token = tokens[i];
            if (curr === null || curr === undefined || typeof curr !== 'object') {
                return false;
            }
            curr = curr[token];
        }
        if (curr !== null && curr !== undefined && typeof curr === 'object') {
            const lastToken = tokens[tokens.length - 1];
            if (expectedSource !== undefined && curr[lastToken] !== expectedSource) {
                return false;
            }
            curr[lastToken] = value;
            return true;
        }
        return false;
    }

    /**
     * Load and parse a patch package (.patch.json or .patch.json.gz)
     */
    static loadPatch(patchPath) {
        if (!fs.existsSync(patchPath)) {
            throw new Error(`Patch file not found: ${patchPath}`);
        }
        const fileBuffer = fs.readFileSync(patchPath);
        let jsonStr;
        if (fileBuffer.length >= 2 && fileBuffer[0] === 0x1f && fileBuffer[1] === 0x8b) {
            jsonStr = zlib.gunzipSync(fileBuffer).toString('utf-8');
        } else {
            jsonStr = fileBuffer.toString('utf-8');
        }
        return JSON.parse(jsonStr);
    }

    /**
     * Locate data and fonts directory in game directory
     */
    static findGameDirs(gameDir) {
        let dataDir = null;
        let fontsDir = null;
        let langDir = null;

        if (fs.existsSync(path.join(gameDir, 'www', 'data'))) {
            dataDir = path.join(gameDir, 'www', 'data');
        } else if (fs.existsSync(path.join(gameDir, 'data'))) {
            dataDir = path.join(gameDir, 'data');
        } else {
            const entries = fs.readdirSync(gameDir, { withFileTypes: true });
            for (const entry of entries) {
                if (entry.isDirectory()) {
                    const subWwwData = path.join(gameDir, entry.name, 'www', 'data');
                    const subData = path.join(gameDir, entry.name, 'data');
                    if (fs.existsSync(subWwwData)) {
                        dataDir = subWwwData;
                        break;
                    } else if (fs.existsSync(subData)) {
                        dataDir = subData;
                        break;
                    }
                }
            }
        }

        if (fs.existsSync(path.join(gameDir, 'www', 'fonts'))) {
            fontsDir = path.join(gameDir, 'www', 'fonts');
        } else if (fs.existsSync(path.join(gameDir, 'fonts'))) {
            fontsDir = path.join(gameDir, 'fonts');
        }

        // GameMaker localization layout (e.g. Undertale-style games): lang/*.json
        if (fs.existsSync(path.join(gameDir, 'lang')) &&
            fs.readdirSync(path.join(gameDir, 'lang')).some(f => f.endsWith('.json'))) {
            langDir = path.join(gameDir, 'lang');
        }

        return { dataDir, fontsDir, langDir };
    }

    /**
     * Locate Godot .pck files in game directory (top-level or 1-level subdirectory)
     */
    static findGodotPckFiles(gameDir) {
        const pckFiles = [];
        const entries = fs.readdirSync(gameDir, { withFileTypes: true });
        for (const entry of entries) {
            if (entry.name === '.chanox2') continue;
            const fullPath = path.join(gameDir, entry.name);
            if (entry.isFile() && entry.name.toLowerCase().endsWith('.pck')) {
                pckFiles.push(fullPath);
            } else if (entry.isDirectory()) {
                try {
                    for (const sub of fs.readdirSync(fullPath, { withFileTypes: true })) {
                        if (sub.isFile() && sub.name.toLowerCase().endsWith('.pck')) {
                            pckFiles.push(path.join(fullPath, sub.name));
                        }
                    }
                } catch (_) {
                    // ignore unreadable subdirectories
                }
            }
        }
        return pckFiles;
    }

    /**
     * Resolve Lingo CLI executable path if not provided by caller
     */
    static resolveLingoExecutable(customPath) {
        if (customPath && fs.existsSync(customPath)) {
            return customPath;
        }
        const isWin = process.platform === 'win32';
        const binaryNames = isWin ? ['lingo.exe', 'nst.exe'] : ['lingo', 'nst'];
        const homeDir = process.env.HOME || process.env.USERPROFILE || '';
        const candidates = [];
        if (homeDir) {
            for (const bin of binaryNames) {
                candidates.push(path.join(homeDir, '.local', 'bin', bin));
            }
        }
        for (const dir of ['/usr/local/bin', '/usr/bin', '/opt/lingo/bin', '/opt/nst/bin']) {
            for (const bin of binaryNames) {
                candidates.push(path.join(dir, bin));
            }
        }
        for (const candidate of candidates) {
            if (fs.existsSync(candidate)) {
                return candidate;
            }
        }
        try {
            const cmd = isWin ? 'where' : 'which';
            for (const bin of binaryNames) {
                const out = execFileSync(cmd, [bin], { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
                const firstLine = out.split(/\r?\n/)[0];
                if (firstLine && fs.existsSync(firstLine)) {
                    return firstLine;
                }
            }
        } catch (_) {
            // not in PATH
        }
        return null;
    }

    /**
     * Walk JSON tree and apply dictionary translations for shifted/reordered dialogue
     */
    static applyDictionaryWalk(node, dict) {
        if (!node || typeof node !== 'object') return 0;
        let count = 0;

        // Check RPG Maker Event command
        if (node.code !== undefined && Array.isArray(node.parameters)) {
            const code = node.code;
            const params = node.parameters;

            // CodeShowTextLine (401), CodeShowScrollingText (105), CodeShowScrollingTextLine (405)
            if (code === 401 || code === 105 || code === 405) {
                if (typeof params[0] === 'string' && dict.has(params[0])) {
                    params[0] = dict.get(params[0]);
                    count++;
                }
            } else if (code === 102) {
                // Choices
                if (Array.isArray(params[0])) {
                    for (let i = 0; i < params[0].length; i++) {
                        if (typeof params[0][i] === 'string' && dict.has(params[0][i])) {
                            params[0][i] = dict.get(params[0][i]);
                            count++;
                        }
                    }
                }
            } else if (code === 101) {
                // Speaker name (MZ parameter index 4)
                if (params.length > 4 && typeof params[4] === 'string' && dict.has(params[4])) {
                    params[4] = dict.get(params[4]);
                    count++;
                }
            } else if (code === 320 || code === 324) {
                // Change Name / Nickname
                if (params.length > 1 && typeof params[1] === 'string' && dict.has(params[1])) {
                    params[1] = dict.get(params[1]);
                    count++;
                }
            }
            return count;
        }

        if (Array.isArray(node)) {
            for (let i = 0; i < node.length; i++) {
                if (typeof node[i] === 'string') {
                    if (dict.has(node[i])) {
                        node[i] = dict.get(node[i]);
                        count++;
                    }
                } else if (typeof node[i] === 'object') {
                    count += this.applyDictionaryWalk(node[i], dict);
                }
            }
            return count;
        }

        for (const [key, val] of Object.entries(node)) {
            if (BLACKLISTED_KEYS.has(key)) continue;
            if (typeof val === 'string') {
                if (dict.has(val)) {
                    node[key] = dict.get(val);
                    count++;
                }
            } else if (typeof val === 'object') {
                count += this.applyDictionaryWalk(val, dict);
            }
        }

        return count;
    }

    /**
     * Apply patch to game
     */
    static async applyPatch({ gamePath, patchPath, modId, lingoPath }) {
        console.log(`[Patcher] Applying patch ${patchPath} to ${gamePath} (modId: ${modId})`);
        
        const pkg = this.loadPatch(patchPath);
        if (!pkg.entries || !Array.isArray(pkg.entries)) {
            throw new Error('Invalid patch package: missing or invalid entries list');
        }

        if (pkg.engine === 'godot') {
            return this.applyGodotPatch({ gamePath, patchPath, pkg, modId, lingoPath });
        }

        const { dataDir, fontsDir, langDir } = this.findGameDirs(gamePath);
        if (!dataDir && !langDir) {
            if (this.findGodotPckFiles(gamePath).length > 0) {
                return this.applyGodotPatch({ gamePath, patchPath, pkg, modId, lingoPath });
            }
            throw new Error(`Could not locate game data or lang directory in ${gamePath}`);
        }

        // GameMaker layout: patch keys are flat lang.json keys; the source map
        // is eng.json and the translated result overwrites tha.json (same
        // behavior as `lingo apply-patch` generic parser)
        if (!dataDir && langDir) {
            return this.applyGamemakerPatch({ gamePath, langDir, pkg, modId });
        }

        // Prepare backup directory
        const timestamp = Date.now();
        const backupId = `mod_${modId}_${timestamp}`;
        const backupDir = path.join(gamePath, '.chanox2', 'backups', backupId);
        fs.mkdirSync(backupDir, { recursive: true });

        // Group patch entries by file and build dictionary for fallback
        const entriesByFile = new Map();
        const fileDicts = new Map();
        const globalDict = new Map();

        for (const entry of pkg.entries) {
            if (!entry.tgt || entry.tgt === entry.src) continue;
            const fileName = path.basename(entry.file);
            if (!entriesByFile.has(fileName)) {
                entriesByFile.set(fileName, []);
                fileDicts.set(fileName, new Map());
            }
            entriesByFile.get(fileName).push(entry);
            fileDicts.get(fileName).set(entry.src, entry.tgt);
            globalDict.set(entry.src, entry.tgt);
        }

        const backedUpFiles = [];
        const patchedFiles = [];
        let totalPatchedEntries = 0;

        // Patch each data file
        for (const [fileName, fileEntries] of entriesByFile.entries()) {
            const targetFilePath = path.join(dataDir, fileName);
            if (!fs.existsSync(targetFilePath)) {
                console.warn(`[Patcher] Target file not found, skipping: ${targetFilePath}`);
                continue;
            }

            // Backup original file
            const backupFilePath = path.join(backupDir, fileName);
            fs.copyFileSync(targetFilePath, backupFilePath);
            backedUpFiles.push({
                originalPath: targetFilePath,
                backupPath: backupFilePath,
                fileName: fileName
            });

            // Read, modify, write
            const originalContent = fs.readFileSync(targetFilePath, 'utf-8');
            let jsonRoot;
            try {
                jsonRoot = JSON.parse(originalContent);
            } catch (err) {
                console.error(`[Patcher] Failed to parse JSON file ${targetFilePath}:`, err);
                continue;
            }

            let filePatchedCount = 0;
            const unappliedEntries = [];

            // Pass 1: Exact Key-Path Match
            for (const entry of fileEntries) {
                const tokens = this.parsePath(entry.key);
                if (this.setPathValue(jsonRoot, tokens, entry.tgt, entry.src)) {
                    filePatchedCount++;
                } else {
                    unappliedEntries.push(entry);
                }
            }

            // Pass 2: Dictionary Fallback for shifted lines/events
            if (unappliedEntries.length > 0) {
                const fallbackDict = new Map();
                for (const unapplied of unappliedEntries) {
                    fallbackDict.set(unapplied.src, unapplied.tgt);
                }
                const dictMatchedCount = this.applyDictionaryWalk(jsonRoot, fallbackDict);
                filePatchedCount += dictMatchedCount;
            }

            // Write patched JSON
            fs.writeFileSync(targetFilePath, JSON.stringify(jsonRoot, null, 2), 'utf-8');
            patchedFiles.push(fileName);
            totalPatchedEntries += filePatchedCount;
        }

        // Setup Thai Font if fontsDir exists
        let fontInjected = false;
        if (fontsDir && fs.existsSync(fontsDir)) {
            try {
                const bundledFontPath = path.join(__dirname, '..', 'assets', 'fonts', 'NotoSansThai-Regular.ttf');
                const targetFontPath = path.join(fontsDir, 'NotoSansThai-Regular.ttf');
                const gameFontCssPath = path.join(fontsDir, 'gamefont.css');

                if (fs.existsSync(bundledFontPath)) {
                    fs.copyFileSync(bundledFontPath, targetFontPath);

                    if (fs.existsSync(gameFontCssPath)) {
                        // Backup gamefont.css
                        const backupCssPath = path.join(backupDir, 'gamefont.css');
                        fs.copyFileSync(gameFontCssPath, backupCssPath);
                        backedUpFiles.push({
                            originalPath: gameFontCssPath,
                            backupPath: backupCssPath,
                            fileName: 'gamefont.css'
                        });

                        let cssContent = fs.readFileSync(gameFontCssPath, 'utf-8');
                        if (!cssContent.includes('NotoSansThai-Regular.ttf')) {
                            cssContent = cssContent.replace(
                                /src:\s*url\(["']?([^"')]+)["']?\);?/i,
                                'src: url("NotoSansThai-Regular.ttf"), url("$1");'
                            );
                            fs.writeFileSync(gameFontCssPath, cssContent, 'utf-8');
                        }
                    }
                    fontInjected = true;
                }
            } catch (err) {
                console.error('[Patcher] Failed to setup Thai font:', err);
            }
        }

        // Save manifest
        const manifest = {
            modId,
            backupId,
            timestamp,
            gamePath,
            patchPath,
            backedUpFiles,
            patchedFiles,
            totalPatchedEntries,
            fontInjected
        };
        fs.writeFileSync(path.join(backupDir, 'backup-manifest.json'), JSON.stringify(manifest, null, 2), 'utf-8');

        console.log(`[Patcher] Successfully patched ${totalPatchedEntries} entries across ${patchedFiles.length} files. Backup: ${backupId}`);

        return {
            success: true,
            backupId,
            totalPatchedEntries,
            filesModified: patchedFiles.length,
            fontInjected
        };
    }

    /**
     * Apply a GameMaker (lang/*.json) patch: keys are flat lang.json keys,
     * the source map is eng.json, and the translated result overwrites
     * tha.json — mirrors lingo's generic parser Inject().
     */
    static applyGamemakerPatch({ gamePath, langDir, pkg, modId }) {
        const sourcePath = path.join(langDir, 'eng.json');
        const targetPath = path.join(langDir, 'tha.json');
        if (!fs.existsSync(sourcePath)) {
            throw new Error(`GameMaker patch requires ${sourcePath}`);
        }

        const timestamp = Date.now();
        const backupId = `mod_${modId}_${timestamp}`;
        const backupDir = path.join(gamePath, '.chanox2', 'backups', backupId);
        fs.mkdirSync(backupDir, { recursive: true });

        const translations = new Map();
        for (const entry of pkg.entries) {
            if (!entry.tgt || entry.tgt === entry.src) continue;
            const key = entry.key || entry.src;
            translations.set(key, entry.tgt);
        }
        if (translations.size === 0) {
            throw new Error('Patch package contains no translatable entries');
        }

        const sourceMap = JSON.parse(fs.readFileSync(sourcePath, 'utf-8'));

        let existing = {};
        let backedUpFiles = [];
        const createdFiles = [];
        if (fs.existsSync(targetPath)) {
            fs.copyFileSync(targetPath, path.join(backupDir, 'tha.json'));
            backedUpFiles.push({
                originalPath: targetPath,
                backupPath: path.join(backupDir, 'tha.json'),
                fileName: 'tha.json'
            });
            existing = JSON.parse(fs.readFileSync(targetPath, 'utf-8'));
        } else {
            createdFiles.push(path.relative(gamePath, targetPath));
        }

        const out = {};
        let patchedEntries = 0;
        for (const [key, value] of Object.entries(sourceMap)) {
            if (typeof value === 'string') {
                if (translations.has(key)) {
                    out[key] = translations.get(key);
                    patchedEntries++;
                } else {
                    out[key] = value;
                }
            } else if (Array.isArray(value)) {
                out[key] = value.map((item, idx) => {
                    if (typeof item !== 'string') return item;
                    const entryId = `${key}[${idx}]`;
                    if (translations.has(entryId)) {
                        patchedEntries++;
                        return translations.get(entryId);
                    }
                    return item;
                });
            } else {
                out[key] = value;
            }
        }

        // Keys that exist only in the current target (game updates) survive
        for (const [key, value] of Object.entries(existing)) {
            if (!(key in out)) out[key] = value;
        }

        fs.writeFileSync(targetPath, JSON.stringify(out, null, 4), 'utf-8');
        const patchedFiles = ['tha.json'];
        let fontInjected = false;

        const backupFile = (filePath, name) => {
            if (!fs.existsSync(filePath)) return;
            const backupPath = path.join(backupDir, name);
            fs.mkdirSync(path.dirname(backupPath), { recursive: true });
            fs.copyFileSync(filePath, backupPath);
            backedUpFiles.push({ originalPath: filePath, backupPath, fileName: name });
        };

        // Extra files bundled in the patch (e.g. the Thai font for lang fonts/)
        for (const file of (Array.isArray(pkg.files) ? pkg.files : [])) {
            if (!file || typeof file.path !== 'string' || !file.path) continue;
            const rel = path.normalize(file.path);
            if (path.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${path.sep}`)) {
                throw new Error(`Invalid patch file path: ${file.path}`);
            }
            const dest = path.join(gamePath, rel);
            if (fs.existsSync(dest)) backupFile(dest, rel);
            else createdFiles.push(rel);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.writeFileSync(dest, Buffer.from(String(file.data || ''), 'base64'));
            patchedFiles.push(rel);
            if (rel.startsWith(path.join('lang', 'fonts') + path.sep)) fontInjected = true;
        }

        // Language registration blocks for lang/support.json (selectable languages)
        if (Array.isArray(pkg.support) && pkg.support.length > 0) {
            const supportPath = path.join(langDir, 'support.json');
            if (!fs.existsSync(supportPath)) {
                throw new Error(`Patch registers a language but ${supportPath} is missing`);
            }
            backupFile(supportPath, 'support.json');
            const blocks = JSON.parse(fs.readFileSync(supportPath, 'utf-8'));
            if (!Array.isArray(blocks)) {
                throw new Error(`${supportPath} is not a JSON array`);
            }
            for (const block of pkg.support) {
                if (!block || typeof block.lang_name !== 'string' || !block.lang_name) continue;
                const idx = blocks.findIndex((b) => b && b.lang_name === block.lang_name);
                if (idx >= 0) blocks[idx] = { ...blocks[idx], ...block };
                else blocks.push(block);
            }
            fs.writeFileSync(supportPath, JSON.stringify(blocks, null, 4), 'utf-8');
            patchedFiles.push('support.json');
        }

        const manifest = {
            modId,
            backupId,
            timestamp,
            gamePath,
            patchPath: pkg._patchPath || null,
            backedUpFiles,
            patchedFiles,
            createdFiles,
            totalPatchedEntries: patchedEntries,
            fontInjected,
            engine: 'gamemaker'
        };
        fs.writeFileSync(path.join(backupDir, 'backup-manifest.json'), JSON.stringify(manifest, null, 2), 'utf-8');

        console.log(`[Patcher] GameMaker patch applied: ${patchedEntries} entries -> tha.json. Backup: ${backupId}`);
        return {
            success: true,
            backupId,
            totalPatchedEntries: patchedEntries,
            filesModified: patchedFiles.length,
            fontInjected
        };
    }

    /**
     * Apply patch to a Godot game (.pck) via `lingo apply-patch`, backing up .pck files first.
     */
    static applyGodotPatch({ gamePath, patchPath, pkg, modId, lingoPath }) {
        const pckFiles = this.findGodotPckFiles(gamePath);
        if (pckFiles.length === 0) {
            throw new Error(`Could not locate Godot .pck file in ${gamePath}`);
        }

        const lingoBin = this.resolveLingoExecutable(lingoPath);
        if (!lingoBin) {
            throw new Error('Lingo CLI executable not found. Please install or configure Lingo CLI to apply Godot patches.');
        }

        const timestamp = Date.now();
        const backupId = `mod_${modId}_${timestamp}`;
        const backupDir = path.join(gamePath, '.chanox2', 'backups', backupId);
        fs.mkdirSync(backupDir, { recursive: true });

        const backedUpFiles = [];
        const patchedFiles = [];
        for (const pckPath of pckFiles) {
            const relPath = path.relative(gamePath, pckPath);
            const backupPath = path.join(backupDir, relPath);
            fs.mkdirSync(path.dirname(backupPath), { recursive: true });
            fs.copyFileSync(pckPath, backupPath);
            backedUpFiles.push({ originalPath: pckPath, backupPath });
            patchedFiles.push(relPath);
        }

        try {
            execFileSync(lingoBin, ['apply-patch', '-game', gamePath, '-patch', patchPath], {
                encoding: 'utf-8',
                stdio: ['ignore', 'pipe', 'pipe']
            });
        } catch (err) {
            // Restore original .pck files if patching fails mid-way
            for (const item of backedUpFiles) {
                if (fs.existsSync(item.backupPath)) {
                    fs.copyFileSync(item.backupPath, item.originalPath);
                }
            }
            const detail = (err.stderr || err.stdout || err.message || '').toString().trim();
            throw new Error(`Godot patch failed: ${detail}`);
        }

        const totalPatchedEntries = pkg.entries.filter(e => e.tgt && e.tgt !== e.src).length;
        const manifest = {
            modId,
            backupId,
            timestamp,
            gamePath,
            patchPath,
            backedUpFiles,
            patchedFiles,
            totalPatchedEntries,
            fontInjected: false,
            engine: 'godot'
        };
        fs.writeFileSync(path.join(backupDir, 'backup-manifest.json'), JSON.stringify(manifest, null, 2), 'utf-8');

        console.log(`[Patcher] Godot patch applied: ${totalPatchedEntries} entries -> ${patchedFiles.join(', ')}. Backup: ${backupId}`);
        return {
            success: true,
            backupId,
            totalPatchedEntries,
            filesModified: patchedFiles.length,
            fontInjected: false
        };
    }

    /**
     * Rollback a previously applied patch
     */
    static async rollbackPatch({ gamePath, backupId }) {
        console.log(`[Patcher] Rolling back backup ${backupId} in ${gamePath}`);
        const backupDir = path.join(gamePath, '.chanox2', 'backups', backupId);
        const manifestPath = path.join(backupDir, 'backup-manifest.json');

        if (!fs.existsSync(manifestPath)) {
            throw new Error(`Backup manifest not found: ${manifestPath}`);
        }

        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));

        // Restore backed up files
        for (const item of manifest.backedUpFiles || []) {
            if (fs.existsSync(item.backupPath)) {
                fs.copyFileSync(item.backupPath, item.originalPath);
                console.log(`[Patcher] Restored ${item.originalPath}`);
            }
        }

        // Remove files that did not exist before this patch (e.g. a newly shipped font)
        for (const rel of manifest.createdFiles || []) {
            const created = path.join(gamePath, rel);
            if (fs.existsSync(created)) {
                try {
                    fs.unlinkSync(created);
                } catch (e) {
                    // ignore
                }
            }
        }

        // Clean up injected font if present
        if (manifest.fontInjected) {
            const { fontsDir } = this.findGameDirs(gamePath);
            if (fontsDir) {
                const injectedFontPath = path.join(fontsDir, 'NotoSansThai-Regular.ttf');
                if (fs.existsSync(injectedFontPath)) {
                    try {
                        fs.unlinkSync(injectedFontPath);
                    } catch (e) {
                        // ignore
                    }
                }
            }
        }

        fs.renameSync(manifestPath, manifestPath + '.rolledback');
        console.log(`[Patcher] Rollback completed for ${backupId}`);

        return { success: true };
    }

    /**
     * Get list of backups for a mod
     */
    static getModBackups({ gamePath, modId }) {
        const rootBackupDir = path.join(gamePath, '.chanox2', 'backups');
        if (!fs.existsSync(rootBackupDir)) return [];

        const dirs = fs.readdirSync(rootBackupDir);
        const backups = [];

        for (const dirName of dirs) {
            if (dirName.startsWith(`mod_${modId}_`)) {
                const manifestPath = path.join(rootBackupDir, dirName, 'backup-manifest.json');
                if (fs.existsSync(manifestPath)) {
                    try {
                        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
                        backups.push({
                            id: dirName,
                            timestamp: manifest.timestamp,
                            fileCount: (manifest.backedUpFiles || []).length,
                            patchedEntries: manifest.totalPatchedEntries || 0,
                            fontInjected: manifest.fontInjected || false
                        });
                    } catch (e) {
                        // ignore malformed
                    }
                }
            }
        }
        return backups.sort((a, b) => b.timestamp - a.timestamp);
    }
}

module.exports = PatcherService;
