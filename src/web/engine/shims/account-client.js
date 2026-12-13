'use strict';
// files.js passes the answer of shims/http.js, whose headers are a plain object of lowercase names, as Node's are.
const { AccountError, errorDetails: details } = require('../../../main/account/wire');
const errorDetails = (json, res) => details(json, res && res.headers);
module.exports = { AccountError, errorDetails };
