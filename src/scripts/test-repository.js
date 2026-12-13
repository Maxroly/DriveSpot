import { pool } from '../db/connection.js';
import * as repository from '../repositories/poiRepository.js';
import { groupPois } from '../services/clusters.js';

// Recherche « 79 Rue du Dauphiné, 69003 Lyon » (adresse de l'école) faite dans DriveSpot.
const center = {
  latitude: 45.75326,
  longitude: 4.870598,
};

try {
  const search = await repository.findSearch(center);
  if (!search) {
    console.log("Aucune recherche enregistrée pour l'école : lancez-la d'abord dans DriveSpot.");
  } else {
    console.log('Recherche trouvée :', search);

    // Clusters calculés par le SGBD.
    const dbClusters = await repository.findClusters(search.id);
    console.log(`Clusters SGBD : ${dbClusters.length}`);
    console.table(
      dbClusters.map((cluster) => ({
        case: cluster.id,
        poi: cluster.count,
        categories: cluster.categoryCount,
        latitude: cluster.latitude.toFixed(6),
        longitude: cluster.longitude.toFixed(6),
      })),
    );

    // Même calcul en JavaScript sur les POI de la recherche, pour vérification.
    const jsClusters = groupPois(await repository.findPois(search.id));
    const jsById = new Map(jsClusters.map((cluster) => [cluster.id, cluster]));
    const dbIds = new Set(dbClusters.map((cluster) => cluster.id));
    const missingInDb = jsClusters.filter((cluster) => !dbIds.has(cluster.id));
    const differences = dbClusters.filter((cluster) => {
      const js = jsById.get(cluster.id);
      return (
        !js ||
        js.count !== cluster.count ||
        js.categoryCount !== cluster.categoryCount ||
        Math.abs(js.latitude - cluster.latitude) > 1e-9 ||
        Math.abs(js.longitude - cluster.longitude) > 1e-9
      );
    });
    console.log(
      `Clusters JavaScript : ${jsClusters.length} | clusters différents : ${
        differences.length + missingInDb.length
      }`,
    );
  }
} finally {
  await pool.end();
}
