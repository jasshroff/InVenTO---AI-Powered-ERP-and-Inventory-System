import yfinance as yf
import pandas as pd
import numpy as np
import time
import json
from datetime import datetime, timedelta

def get_live_metal_prices():
    try:
        gold = yf.Ticker('GC=F')
        silver = yf.Ticker('SI=F')
        usdinr = yf.Ticker('USDINR=X')
        gold_usd_oz = gold.history(period='1d')['Close'].iloc[-1]
        silver_usd_oz = silver.history(period='1d')['Close'].iloc[-1]
        exchange_rate = usdinr.history(period='1d')['Close'].iloc[-1]
        return {
            'gold_inr_10g': round((gold_usd_oz / 31.1035) * 10 * exchange_rate, 2),
            'silver_inr_kg': round((silver_usd_oz / 31.1035) * 1000 * exchange_rate, 2),
            'exchange_rate_usdinr': round(float(exchange_rate), 2),
            'currency': 'INR', 'status': 'Live'
        }
    except Exception as e:
        return {'status': f'Error: {e}', 'currency': 'INR'}

def predict_tomorrow_rates():
    try:
        gold = yf.Ticker('GC=F').history(period='1mo')['Close']
        silver = yf.Ticker('SI=F').history(period='1mo')['Close']
        usdinr = yf.Ticker('USDINR=X').history(period='1mo')['Close']
        def get_drift(series): return series.iloc[-1] * (1 + series.pct_change().mean())
        pred_g, pred_s, pred_e = get_drift(gold), get_drift(silver), get_drift(usdinr)
        return {
            'predicted_gold_inr_10g': round((pred_g / 31.1035) * 10 * pred_e, 2),
            'predicted_silver_inr_kg': round((pred_s / 31.1035) * 1000 * pred_e, 2)
        }
    except: return {'status': 'Forecast Unavailable'}

class JewelleryRecommender:
    def __init__(self, classifier, label_enc_season, feature_cols, season_prod_norm, occ_prod_norm, reg_prod_norm, catalogue, le_params):
        self.clf = classifier
        self.le_season = label_enc_season
        self.feature_cols = feature_cols
        self.season_aff = season_prod_norm
        self.occ_aff = occ_prod_norm
        self.reg_aff = reg_prod_norm
        self.catalogue = catalogue
        self.le_map = le_params
        self.all_products = list(catalogue.keys())

    def _safe_enc(self, le, val): 
        try: return int(le.transform([val])[0]) 
        except: return 0

    def _build_features(self, ctx):
        dt = pd.to_datetime(ctx.get("date", datetime.now()))
        mon, wk, dow = dt.month, dt.isocalendar()[1], dt.weekday()
        row = [mon, np.sin(2*np.pi*mon/12), np.cos(2*np.pi*mon/12), wk, np.sin(2*np.pi*wk/52), np.cos(2*np.pi*wk/52), 
               dow, np.sin(2*np.pi*dow/7), np.cos(2*np.pi*dow/7), (mon-1)//3+1, int(dow>=5), dt.year, 
               ctx.get("fest_boost", 1.0), ctx.get("is_fest", 0),
               self._safe_enc(self.le_map['region'], ctx.get('region', 'North')),
               0, 
               self._safe_enc(self.le_map['age'], ctx.get('age_group', '26-35')),
               self._safe_enc(self.le_map['gender'], ctx.get('gender', 'F')),
               self._safe_enc(self.le_map['ctype'], ctx.get('customer_type', 'Regular')),
               ctx.get('cust_txn_count', 5), 1.0, 2.0, 0, 0, 0, 0, 0]
        return np.array(row, dtype=np.float32).reshape(1, -1)

    def recommend(self, context):
        t_start = time.time()
        live_market = get_live_metal_prices()
        forecast = predict_tomorrow_rates()
        feat_row = self._build_features(context)
        proba = self.clf.predict_proba(feat_row)[0]
        season = self.le_season.inverse_transform([proba.argmax()])[0]
        scores = pd.Series(0.0, index=self.all_products)
        if season in self.season_aff.index: scores += 0.4 * self.season_aff.loc[season]
        if context.get('occasion') in self.occ_aff.index: scores += 0.3 * self.occ_aff.loc[context['occasion']]
        recs = []
        for rank, (pid, score) in enumerate(scores.sort_values(ascending=False).head(context.get('top_n', 5)).items(), 1):
            recs.append({"rank": rank, "product_id": pid, "product_name": self.catalogue[pid]['name'], "score": round(score, 4)})
        return {
            "market_context": {"live_rates": live_market, "forecast": forecast},
            "season_prediction": {"season": season, "confidence": f"{round(proba.max()*100, 2)}%"},
            "recommendations": recs,
            "latency_ms": round((time.time() - t_start) * 1000, 2)
        }

if __name__ == "__main__":
    import sys
    
    print("💎 InVenTO AI - Jewellery Service Test 💎")
    print("-" * 40)
    
    # Test 1: Market Rates
    print("\n📈 Fetching Live Market Rates...")
    market_rates = get_live_metal_prices()
    print(json.dumps(market_rates, indent=2))
    
    # Test 2: Forecast
    print("\n🔮 Predicting Tomorrow's Rates...")
    forecast = predict_tomorrow_rates()
    print(json.dumps(forecast, indent=2))
    
    # Test 3: Mock Recommendation
    print("\n🤖 Running Mock Recommendation...")
    try:
        from sklearn.ensemble import RandomForestClassifier
        from sklearn.preprocessing import LabelEncoder
        
        # Mock data for demonstration
        le_season = LabelEncoder()
        le_season.fit(['Wedding', 'Festival', 'Everyday', 'Bridal'])
        
        le_region = LabelEncoder()
        le_region.fit(['North', 'South', 'East', 'West'])
        
        le_age = LabelEncoder()
        le_age.fit(['18-25', '26-35', '36-50', '50+'])
        
        le_gender = LabelEncoder()
        le_gender.fit(['M', 'F', 'O'])
        
        le_ctype = LabelEncoder()
        le_ctype.fit(['Regular', 'Premium', 'New'])
        
        # Simple mock classifier
        mock_clf = RandomForestClassifier(n_estimators=10)
        # Train on dummy data
        X_dummy = np.random.rand(10, 27)
        y_dummy = np.array([0, 1, 2, 3, 0, 1, 2, 3, 0, 1])
        mock_clf.fit(X_dummy, y_dummy)
        
        catalogue = {
            "P001": {"name": "Gold Temple Necklace"},
            "P002": {"name": "Diamond Stud Earrings"},
            "P003": {"name": "22K Gold Bangle Set"},
            "P004": {"name": "Silver Payal (Anklet)"},
            "P005": {"name": "Platinum Wedding Band"}
        }
        
        # Affinities (Mock Series/DataFrames)
        season_aff = pd.DataFrame(np.random.rand(4, 5), index=['Wedding', 'Festival', 'Everyday', 'Bridal'], columns=catalogue.keys())
        occ_aff = pd.DataFrame(np.random.rand(4, 5), index=['Wedding', 'Anniversary', 'Birthday', 'Gift'], columns=catalogue.keys())
        
        recommender = JewelleryRecommender(
            classifier=mock_clf,
            label_enc_season=le_season,
            feature_cols=[], # Not used in recommendation logic currently
            season_prod_norm=season_aff,
            occ_prod_norm=occ_aff,
            reg_prod_norm=None,
            catalogue=catalogue,
            le_params={
                'region': le_region,
                'age': le_age,
                'gender': le_gender,
                'ctype': le_ctype
            }
        )
        
        test_context = {
            "region": "South",
            "age_group": "26-35",
            "gender": "F",
            "customer_type": "Premium",
            "occasion": "Wedding",
            "top_n": 3
        }
        
        results = recommender.recommend(test_context)
        print(json.dumps(results, indent=2))
        
    except Exception as e:
        print(f"\n⚠️ Mock recommendation failed: {e}")
        print("Note: This requires sklearn and pre-trained components.")
