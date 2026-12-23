# AMPX Engineering Changelog

- [1] perf(layer1): calibrate RC thermal resistance to 0.004 C/mW
- [2] perf(layer1): refine DVFS big-cluster power exponent (1.58)
- [3] perf(layer1): refine DVFS LITTLE-cluster power exponent (1.18)
- [4] perf(layer1): refine GPU dynamic power curve (1.50)
- [5] perf(layer1): add modem tail power penalty under weak LTE signal
- [6] perf(layer1): add temperature-dependent static leakage model
- [7] perf(layer1): calibrate skin temperature thermal coupling constant
- [8] perf(layer1): tune LMK memory pressure threshold at 88%
- [9] feat(layer1): support Perfetto traceEvents JSON schema normalization
- [10] feat(layer2): detect thermal+CPU contention above 41.0C
- [11] feat(layer2): detect weak-signal modem thermal contention below -100dBm
- [12] feat(layer2): detect high RAM/LMK pressure contention above 80%
- [13] feat(layer2): detect background I/O big-cluster cycle contention
- [14] feat(layer2): compute normalized foreground priority score
- [15] feat(layer3): standardize 16-feature vector with offline StandardScaler
- [16] feat(layer3): add rolling 5-tick moving average for CPU and GPU
- [17] feat(layer3): compute temporal CPU and GPU first-order deltas
- [18] feat(layer3): compute 4-tick SoC temperature slope feature
