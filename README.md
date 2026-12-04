# Fraud and anomaly detection (streaming)

Scores every transaction as it arrives and routes it: approve, send to a human review queue, or block. Node backend plus a static demo.

- **Live demo:** https://princ09.github.io/fraud-detection-stream/ (pick "Live API" to use the Render backend)
- **API:** https://fraud-detection-stream.onrender.com/health

## How it scores
- **Per-user features, updated one event at a time:** running mean and standard deviation of amount (Welford), transactions in the last 10 minutes, new device, travel speed from the previous location (haversine), night hour, category risk.
- **Rules** with weights and a plain-English reason (amount spike, velocity, impossible travel, new device on a risky category, night-time gift cards).
- **Small logistic regression** trained by SGD. A warm start uses a labelled synthetic history; analyst "Fraud / Legit" labels in the review queue train it further online.
- **Final score** = half rule score, half model probability. Below 0.35 approve, 0.35 to 0.75 review, above 0.75 block. Blocked traffic does not update the user's baseline.

## API
`POST /score`, `POST /simulate`, `GET /queue`, `POST /review`, `GET /stats`, `POST /reset`.

## Run
    npm test
    npm start

## Honest limits
- All data is synthetic and generated with a fixed seed, so the fraud patterns are simple and the model scores very well on them (about 99% recall, no false alarms in the unit test). That says nothing about real-world performance; real fraud is adversarial and imbalanced.
- Thresholds and rule weights are hand-set, not tuned. There is no feature store, no model versioning and no delayed-label handling.
- State is in memory, shared by all demo visitors, and resets on restart. Render free sleeps when idle (about 50 s to wake). No auth.
