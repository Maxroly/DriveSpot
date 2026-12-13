-- Requête SQL pour récupérer les POI groupés par grille de coordonnées arrondies à 3 décimales
SELECT
  ROUND(p.latitude::numeric, 3)          AS grid_latitude,   -- 2. case arrondie à 3 décimales
  ROUND(p.longitude::numeric, 3)         AS grid_longitude,
  COUNT(*)                               AS poi_count,       -- 3. nombre de POI
  COUNT(DISTINCT NULLIF(p.category, '')) AS category_count,  -- 3. catégories distinctes
  AVG(p.latitude)                        AS latitude,        -- 4. coordonnées moyennes
  AVG(p.longitude)                       AS longitude
FROM pois p
JOIN search_pois sp ON sp.osm_type = p.osm_type AND sp.osm_id = p.osm_id
WHERE sp.search_id = 1
GROUP BY grid_latitude, grid_longitude
HAVING COUNT(DISTINCT NULLIF(p.category, '')) >= 3           -- 4. au moins 3 catégories
ORDER BY poi_count DESC, grid_latitude, grid_longitude;