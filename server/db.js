// MySQL access: one connection pool, parameterised queries only (values go in `?`, never in the SQL text).
const mysql = require('mysql2/promise');
const config = require('./config');
const { AppError } = require('./errors');

const pool = mysql.createPool({
  ...config.db,
  connectionLimit: 10,
  dateStrings: true,      // DATE columns come back as 'YYYY-MM-DD' text, so no time-zone shifts
  decimalNumbers: true,   // DECIMAL columns come back as numbers
});

// Turn low-level MySQL connection failures into a message a user can act on
function friendly(error) {
  const down = ['ECONNREFUSED', 'ER_ACCESS_DENIED_ERROR', 'ER_BAD_DB_ERROR', 'PROTOCOL_CONNECTION_LOST', 'ETIMEDOUT'];
  if (down.includes(error.code)) {
    return new AppError(503, 'DB_DOWN', 'The database is not reachable. Check that MySQL is running and the DB_ settings in .env.');
  }
  return error;
}

async function query(sql, params = []) {
  try {
    const [rows] = await pool.query(sql, params);
    return rows;
  } catch (error) {
    throw friendly(error);
  }
}

// Runs fn(conn) inside BEGIN ... COMMIT; any error rolls everything back
async function transaction(fn) {
  let conn;
  try {
    conn = await pool.getConnection();
  } catch (error) {
    throw friendly(error);
  }
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (error) {
    await conn.rollback();
    throw friendly(error);
  } finally {
    conn.release();
  }
}

module.exports = { pool, query, transaction };
