import {pool} from '../db/connection.js';

export async function countPois() {
    const result = await pool.query("SELECT COUNT(*) FROM pois");
    return Number(result.rows[0].count);
}

function centerKey(center) {
  return `${center.latitude.toFixed(5)}:${center.longitude.toFixed(5)}`;
}

export async function findSearch(center) {
  const result = await pool.query("SELECT id, latitude, longitude, adresse FROM searches WHERE center_key = $1 LIMIT 1;", [centerKey(center)]);
  return result.rows[0];
}

export async function findPois(searchId) {
  const result = await pool.query(
    `SELECT p.osm_type, p.osm_id, p.name, p.category, p.category_label,
            p.latitude, p.longitude, p.source, p.tags
     FROM pois p
     INNER JOIN search_pois sp ON p.osm_type = sp.osm_type AND p.osm_id = sp.osm_id
     WHERE sp.search_id = $1;`,
    [searchId],
  );
  return result.rows.map((row) => ({
    id: `${row.osm_type}/${row.osm_id}`,
    osmType: row.osm_type,
    osmId: Number(row.osm_id), // BIGINT renvoyé en chaîne par pg
    name: row.name,
    category: row.category,
    categoryLabel: row.category_label,
    latitude: row.latitude,
    longitude: row.longitude,
    source: row.source,
    tags: row.tags,
  }));
}

const CLUSTER_AGGREGATE_SQL = `
  SELECT ROUND(p.latitude::numeric, 3)          AS grid_latitude,
         ROUND(p.longitude::numeric, 3)         AS grid_longitude,
         COUNT(*)                               AS poi_count,
         COUNT(DISTINCT NULLIF(p.category, '')) AS category_count,
         AVG(p.latitude)                        AS latitude,
         AVG(p.longitude)                       AS longitude
  FROM search_pois sp
  INNER JOIN pois p ON p.osm_type = sp.osm_type AND p.osm_id = sp.osm_id
  WHERE sp.search_id = $1
  GROUP BY grid_latitude, grid_longitude
  HAVING COUNT(DISTINCT NULLIF(p.category, '')) >= $2`;

function mapClusterRow(row) {
  return {
    id: `${row.grid_latitude}:${row.grid_longitude}`,
    gridLatitude: Number(row.grid_latitude),
    gridLongitude: Number(row.grid_longitude),
    count: Number(row.poi_count),
    categoryCount: Number(row.category_count),
    latitude: row.latitude,
    longitude: row.longitude,
  };
}

export async function findClusters(searchId, categoryThreshold = 3) {
  const result = await pool.query(
    `${CLUSTER_AGGREGATE_SQL}
     ORDER BY grid_latitude, grid_longitude;`,
    [searchId, categoryThreshold],
  );
  return result.rows.map(mapClusterRow);
}

export async function refreshClusters(searchId, db = pool, categoryThreshold = 3) {
  await db.query('DELETE FROM clusters WHERE search_id = $1', [searchId]);
  const result = await db.query(
    `INSERT INTO clusters (search_id, grid_latitude, grid_longitude, poi_count,
                           category_count, latitude, longitude)
     SELECT $1::int, c.grid_latitude, c.grid_longitude, c.poi_count,
            c.category_count, c.latitude, c.longitude
     FROM (${CLUSTER_AGGREGATE_SQL}) c`,
    [searchId, categoryThreshold],
  );
  return result.rowCount;
}

export async function findStoredClusters(searchId) {
  const result = await pool.query(
    `SELECT c.grid_latitude, c.grid_longitude, c.poi_count, c.category_count,
            c.latitude, c.longitude,
            json_agg(json_build_object(
              'id', p.osm_type || '/' || p.osm_id::text,
              'osmType', p.osm_type,
              'osmId', p.osm_id,
              'name', p.name,
              'category', p.category,
              'categoryLabel', p.category_label,
              'latitude', p.latitude,
              'longitude', p.longitude,
              'source', p.source,
              'tags', p.tags
            ) ORDER BY p.osm_type, p.osm_id) AS pois
     FROM clusters c
     INNER JOIN search_pois sp ON sp.search_id = c.search_id
     INNER JOIN pois p ON p.osm_type = sp.osm_type AND p.osm_id = sp.osm_id
     WHERE c.search_id = $1
       AND ROUND(p.latitude::numeric, 3) = c.grid_latitude
       AND ROUND(p.longitude::numeric, 3) = c.grid_longitude
     GROUP BY c.grid_latitude, c.grid_longitude, c.poi_count, c.category_count,
              c.latitude, c.longitude
     ORDER BY c.grid_latitude, c.grid_longitude;`,
    [searchId],
  );
  return result.rows.map((row) => ({ ...mapClusterRow(row), pois: row.pois }));
}

export async function savePois(pois, db = pool) {
  if (pois.length === 0) return 0;

  const result = await db.query(
    `INSERT INTO pois (osm_type, osm_id, name, category, category_label,
                       latitude, longitude, source, tags)
     SELECT * FROM UNNEST(
       $1::text[], $2::bigint[], $3::text[], $4::text[], $5::text[],
       $6::float8[], $7::float8[], $8::text[], $9::jsonb[]
     )
     ON CONFLICT (osm_type, osm_id) DO UPDATE SET
       name = EXCLUDED.name,
       category = EXCLUDED.category,
       category_label = EXCLUDED.category_label,
       latitude = EXCLUDED.latitude,
       longitude = EXCLUDED.longitude,
       tags = EXCLUDED.tags`,
    [
      pois.map((p) => p.osmType),
      pois.map((p) => p.osmId),
      pois.map((p) => p.name),
      pois.map((p) => p.category),
      pois.map((p) => p.categoryLabel),
      pois.map((p) => p.latitude),
      pois.map((p) => p.longitude),
      pois.map((p) => p.source),
      pois.map((p) => JSON.stringify(p.tags)),
    ],
  );
  return result.rowCount;
}

export async function saveSearch(center, pois) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: [search] } = await client.query(
      'INSERT INTO searches (latitude, longitude, adresse, center_key) VALUES ($1, $2, $3, $4) RETURNING id',
      [center.latitude, center.longitude, center.label, centerKey(center)],
    );

    await savePois(pois, client);

    await client.query(
      `INSERT INTO search_pois (search_id, osm_type, osm_id)
       SELECT $1::int, * FROM UNNEST($2::text[], $3::bigint[])
       ON CONFLICT DO NOTHING`,
      [search.id, pois.map((p) => p.osmType), pois.map((p) => p.osmId)],
    );

    await refreshClusters(search.id, client);

    await client.query('COMMIT');
    return search.id;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
