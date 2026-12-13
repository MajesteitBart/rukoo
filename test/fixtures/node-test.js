'use strict';

const test = require('node:test');

// Each case gets a fresh resource. Teardown runs even if the case fails.
function withFixture(setup, teardown) {
  return (name, check) => test(name, async (t) => {
    const fixture = await setup();
    try {
      await check(fixture, t);
    } finally {
      await teardown(fixture);
    }
  });
}

module.exports = { withFixture };
