#pragma once

#include <array>
#include <cstdint>
#include <string>
#include <vector>

namespace android::ampx {

struct TelemetrySample {
    float cpuBigLoad;
    float cpuLittleLoad;
    float gpuLoad;
    float ramPressure;
    float socTempC;
    float skinTempC;
    float powerMw;
    int32_t bgQueueDepth;
    float fgPriority;
    float networkDbm;
    float contentionScore;
};

struct MlForecast {
    float cpuT1;
    float cpuT5;
    float cpuT10;
    float gpuT1;
    float gpuT5;
    float gpuT10;
    float predictedPowerMw;
    float thermalSpikeProb;
    float deferrabilityScore;
};

class AdpfHintWrapper {
public:
    bool init(const std::vector<int32_t>& fgTids, int64_t initialTargetNs);
    void updateTargetWorkDuration(int64_t targetDurationNs);
    void reportActualWorkDuration(int64_t actualDurationNs);
    float queryThermalHeadroom(int32_t forecastSeconds);
    void shutdown();

private:
    void* hintManager_ = nullptr;
    void* hintSession_ = nullptr;
    void* thermalManager_ = nullptr;
};

class AmpxTfliteInference {
public:
    bool loadModel(const std::string& modelPath);
    MlForecast infer(const std::array<float, 16>& normalizedFeatures);
};

class AmpxService {
public:
    bool initialize(const std::string& modelPath);
    void runTick(const TelemetrySample& sample);

private:
    AdpfHintWrapper adpf_;
    AmpxTfliteInference tflite_;
    float biasCorrection_ = 0.0f;
};

}  // namespace android::ampx
