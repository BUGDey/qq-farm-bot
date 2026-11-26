const path = require('node:path');
const { getActiveVersion } = require('../src/config/game-resources');
const { installDirectory, rollbackResources } = require('../src/config/install-game-resources');

async function runResourceCommand([command, input]) {
    const { checkOfficialResources, updateOfficialResources } = require('../src/config/official-cdn-resources');
    if (command === 'check') return checkOfficialResources();
    if (command === 'update') return updateOfficialResources();
    if (command === 'status') return getActiveVersion();
    if (command === 'rollback') return rollbackResources();
    if (command === 'install' && input) return installDirectory(path.resolve(input));
    throw new Error('用法: node core/scripts/game-resources.js status | install <资源目录> | check | update | rollback');
}

if (require.main === module) {
    runResourceCommand(process.argv.slice(2)).then(console.log).catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = { runResourceCommand };
