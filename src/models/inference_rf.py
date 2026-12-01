"""
DisasterRadar.ai - Native JSON Random Forest Inference Engine
Executes Random Forest inference directly from models/random_forest_model.json.
STRICTLY NO PICKLE. Pure NumPy & JSON execution.
"""

import os
import json
import numpy as np
from typing import Dict, List, Union, Any

class NativeRandomForestPredictor:
    def __init__(self, model_json_path: str = None):
        if model_json_path is None:
            base_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
            model_json_path = os.path.join(base_dir, "models", "random_forest_model.json")
            
        self.model_json_path = model_json_path
        self.trees = []
        self.feature_names = []
        self.n_estimators = 0
        self.load_model()

    def load_model(self):
        if not os.path.exists(self.model_json_path):
            raise FileNotFoundError(f"Native Random Forest model JSON not found at {self.model_json_path}")
            
        with open(self.model_json_path, "r") as f:
            data = json.load(f)
            
        self.feature_names = data.get("feature_names", [])
        self.n_estimators = data.get("n_estimators", 0)
        self.trees = data.get("trees", [])
        print(f"Loaded Native Random Forest ({self.n_estimators} trees, {len(self.feature_names)} features) from {self.model_json_path}")

    def _predict_tree(self, tree: dict, sample_vec: np.ndarray) -> np.ndarray:
        """Traverse a single tree down to its leaf node."""
        node = 0
        children_left = tree['children_left']
        children_right = tree['children_right']
        features = tree['feature']
        thresholds = tree['threshold']
        probs = tree['probs']
        
        while children_left[node] != children_right[node]:
            f_idx = features[node]
            thresh = thresholds[node]
            val = sample_vec[f_idx]
            if val <= thresh:
                node = children_left[node]
            else:
                node = children_right[node]
                
        return np.array(probs[node])

    def _complete_feature_dict(self, X: Dict[str, float]) -> Dict[str, float]:
        """Fill any omitted features in a partial feature dict using physical hydrological relationships."""
        r24 = float(X.get('rainfall_24h', 0.0))
        r72 = float(X.get('rainfall_72h', 0.0))
        elev = float(X.get('elevation', 15.0))
        slope = float(X.get('slope', max(0.2, min(25.0, 0.25 + elev / 250.0))))
        urban = float(X.get('urbanization_index', 7.0))
        drain_cap = float(X.get('drainage_capacity', 4.5))
        decay = float(X.get('infrastructure_decay', 5.5))
        unprep = float(X.get('disaster_unpreparedness', 5.5))
        ndwi = float(X.get('ndwi', -0.25))
        ndvi = float(X.get('ndvi', 0.45))

        r1h = float(X['rainfall_1h']) if 'rainfall_1h' in X else round(min(r24, r24 * 0.22), 2)
        r3h = float(X['rainfall_3h']) if 'rainfall_3h' in X else round(min(r24, r1h * 2.1 + r24 * 0.15), 2)
        precip_ratio = float(X['precip_ratio']) if 'precip_ratio' in X else (round(min(1.0, max(0.0, r24 / (r72 + 0.001))), 3) if r72 > 0 else 0.0)
        flow_acc = float(X['flow_accumulation']) if 'flow_accumulation' in X else round(max(0.5, min(250.0, 20.0 / (slope + 0.2))), 2)
        dist_river = float(X['distance_to_river']) if 'distance_to_river' in X else round(max(30.0, min(4000.0, elev * 40.0 + slope * 25.0)), 1)
        impervious = float(X['impervious_surface_ratio']) if 'impervious_surface_ratio' in X else round(min(0.95, max(0.05, (urban / 10.0) * 0.85 + 0.05)), 3)
        dist_drain = float(X['distance_to_drain']) if 'distance_to_drain' in X else round(max(15.0, 420.0 - (urban * 38.0)), 1)
        drain_dens = float(X['drainage_density']) if 'drainage_density' in X else round(max(0.4, min(8.0, (drain_cap * 0.6) - (decay * 0.15) + 1.2)), 2)
        lulc = float(X['land_use_land_cover']) if 'land_use_land_cover' in X else (5.0 if urban >= 7.0 else (4.0 if urban >= 4.0 else 3.0))
        soil_moist = float(X['soil_moisture']) if 'soil_moisture' in X else round(min(0.92, max(0.08, 0.14 + (r72 / 320.0) * 0.52)), 3)
        water_lvl = float(X['water_level']) if 'water_level' in X else round(max(0.2, min(8.5, 0.80 + (r72 / 200.0) * 1.6 + (r24 / 100.0) * 1.1 - (elev / 1200.0))), 2)
        water_contrast = float(X['water_contrast']) if 'water_contrast' in X else round(ndwi - ndvi, 3)

        defaults = {
            'rainfall_24h': r24,
            'rainfall_72h': r72,
            'rainfall_1h': r1h,
            'rainfall_3h': r3h,
            'precip_ratio': precip_ratio,
            'elevation': elev,
            'slope': slope,
            'twi': float(X.get('twi', 3.5)),
            'flow_accumulation': flow_acc,
            'distance_to_river': dist_river,
            'drainage_capacity': drain_cap,
            'urbanization_index': urban,
            'infrastructure_decay': decay,
            'disaster_unpreparedness': unprep,
            'impervious_surface_ratio': impervious,
            'distance_to_drain': dist_drain,
            'drainage_density': drain_dens,
            'land_use_land_cover': lulc,
            'ndwi': ndwi,
            'ndvi': ndvi,
            'water_contrast': water_contrast,
            'soil_moisture': soil_moist,
            'water_level': water_lvl,
            'ponding_hazard': float(X.get('ponding_hazard', 0.0)),
            'drainage_stress': float(X.get('drainage_stress', 0.0)),
        }
        completed = dict(defaults)
        completed.update(X)
        return completed

    def predict_proba(self, X: Union[Dict[str, float], List[float], np.ndarray]) -> np.ndarray:
        """
        Predict class probabilities for single sample or batch.
        Returns array of [P(Safe), P(Flood)].
        """
        if isinstance(X, dict):
            completed_X = self._complete_feature_dict(X)
            sample = np.array([float(completed_X.get(col, 0.0)) for col in self.feature_names])
            is_single = True
        elif isinstance(X, (list, tuple)):
            sample = np.array(X, dtype=float)
            is_single = sample.ndim == 1
        elif isinstance(X, np.ndarray):
            sample = X
            is_single = sample.ndim == 1
        else:
            raise ValueError(f"Unsupported input type: {type(X)}")

        if is_single:
            # Single sample evaluation
            tree_probs = [self._predict_tree(t, sample) for t in self.trees]
            return np.mean(tree_probs, axis=0)
        else:
            # Batch evaluation
            batch_probs = []
            for row in sample:
                tp = [self._predict_tree(t, row) for t in self.trees]
                batch_probs.append(np.mean(tp, axis=0))
            return np.array(batch_probs)

    def predict(self, X: Union[Dict[str, float], List[float], np.ndarray], threshold: float = 0.50) -> Union[int, np.ndarray]:
        """Predict binary class 0 (Safe) or 1 (Flood)."""
        proba = self.predict_proba(X)
        if proba.ndim == 1:
            return int(proba[1] >= threshold)
        else:
            return (proba[:, 1] >= threshold).astype(int)

    def explain(self, X_dict: Dict[str, float]) -> Dict[str, Any]:
        """Produce risk severity, probability, and primary risk contributors."""
        proba = self.predict_proba(X_dict)
        flood_prob = round(float(proba[1]) * 100.0, 2)
        
        if flood_prob >= 75.0:
            level = "CRITICAL"
        elif flood_prob >= 50.0:
            level = "HIGH"
        elif flood_prob >= 25.0:
            level = "MODERATE"
        else:
            level = "LOW"
            
        return {
            "model": "Random Forest (Native JSON)",
            "flood_probability": flood_prob,
            "risk_level": level,
            "prediction": "Flood Warning" if flood_prob >= 50.0 else "Safe / Normal"
        }

if __name__ == "__main__":
    predictor = NativeRandomForestPredictor()
    test_sample = {
        'rainfall_24h': 120.0,
        'rainfall_72h': 260.0,
        'elevation': 8.0,
        'slope': 0.4,
        'twi': 15.2,
        'ndwi': 0.72,
        'ndvi': 0.12,
        'drainage_capacity': 2.0,
        'urbanization_index': 8.5,
        'infrastructure_decay': 7.0,
        'disaster_unpreparedness': 6.5,
        'precip_ratio': 2.15,
        'ponding_hazard': 184.0,
        'water_contrast': 0.60,
        'drainage_stress': 6.0
    }
    result = predictor.explain(test_sample)
    print("\n--- Test Prediction from Native JSON Random Forest ---")
    for k, v in result.items():
        print(f"{k}: {v}")
