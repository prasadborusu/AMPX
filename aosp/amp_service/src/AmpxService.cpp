#include "AmpxService.h"
#include <algorithm>
#include <cmath>

namespace android::ampx {

bool AmpxService::initialize(const std::string& modelPath) {
    if (!tflite_.loadModel(modelPath)) {
        return false;
    }
    return adpf_.init({}, 16'666'667LL);
}

void AmpxService::runTick(const TelemetrySample& sample) {
    // Layer 2/3 feature vector (16 features matching ml/train.py)
    std::array<float, 16> features = {
        sample.cpuBigLoad,
        sample.cpuLittleLoad,
        sample.gpuLoad,
        sample.ramPressure,
        (sample.socTempC - 25.0f) / 35.0f,
        (sample.skinTempC - 24.0f) / 26.0f,
        sample.powerMw / 7000.0f,
        static_cast<float>(sample.bgQueueDepth) / 12.0f,
        sample.fgPriority,
        std::clamp((-sample.networkDbm - 60.0f) / 60.0f, 0.0f, 1.0f),
        sample.contentionScore,
        0.65f * sample.cpuBigLoad + 0.35f * sample.cpuLittleLoad,
        sample.gpuLoad,
        0.0f,
        0.0f,
        0.0f,
    };

    MlForecast forecast = tflite_.infer(features);
    float thermalHeadroom = adpf_.queryThermalHeadroom(5);

    // Layer 4/5: Guardrail + ADPF target duration coordination
    int64_t targetNs = 16'666'667LL;
    if (sample.socTempC >= 43.2f || thermalHeadroom >= 0.95f) {
        // Hard thermal ceiling fallback: relax target duration to curb big-core DVFS boost
        targetNs = 18'500'000LL;
    } else if (forecast.thermalSpikeProb > 0.50f || forecast.deferrabilityScore > 0.45f) {
        // Signal JobScheduler/AppStandby via Binder IPC to defer background jobs
        targetNs = 15'800'000LL;
    }

    adpf_.updateTargetWorkDuration(targetNs);
}

}  // namespace android::ampx
