#include "AmpxService.h"
#include <algorithm>
#include <cmath>

namespace android::ampx {

bool AmpxTfliteInference::loadModel(const std::string& modelPath) {
    (void)modelPath;
    // Production TFLite C++ API:
    // model_ = TfLiteModelCreateFromFile(modelPath.c_str());
    // interpreter_ = TfLiteInterpreterCreate(model_, options_);
    // TfLiteInterpreterAllocateTensors(interpreter_);
    return true;
}

MlForecast AmpxTfliteInference::infer(const std::array<float, 16>& normalizedFeatures) {
    // Stub mirrors 16->48->32->9 output contract of ml/train.py
    float avgLoad = std::clamp(0.65f * normalizedFeatures[0] + 0.35f * normalizedFeatures[1], 0.0f, 1.0f);
    float tempNorm = std::clamp(normalizedFeatures[4], 0.0f, 1.0f);

    MlForecast out{};
    out.cpuT1 = avgLoad;
    out.cpuT5 = avgLoad;
    out.cpuT10 = avgLoad;
    out.gpuT1 = normalizedFeatures[2];
    out.gpuT5 = normalizedFeatures[2];
    out.gpuT10 = normalizedFeatures[2];
    out.predictedPowerMw = normalizedFeatures[6] * 7000.0f;
    out.thermalSpikeProb = std::clamp(tempNorm * 1.15f, 0.0f, 1.0f);
    out.deferrabilityScore = std::clamp(normalizedFeatures[10], 0.0f, 1.0f);
    return out;
}

}  // namespace android::ampx
