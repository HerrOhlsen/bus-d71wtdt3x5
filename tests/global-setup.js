// Builds the fixture site before the browser tests run.
const { execFileSync } = require('child_process');
const path = require('path');

module.exports = async () => {
  execFileSync('python3', [path.join(__dirname, 'make_fixture.py')], { stdio: 'inherit' });
};
