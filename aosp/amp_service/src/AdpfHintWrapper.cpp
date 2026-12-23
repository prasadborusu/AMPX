#include "AmpxService.h"
// In AOSP NDK build:
// #include <android/performance_hint.h>
// #include <android/thermal.h>

namespace android::ampx {

bool AdpfHintWrapper::init(const std::vector<int32_t>& fgTids, int64_t initialTargetNs) {
    (void)fgTids;
    (void)initialTargetNs;
    // Production AOSP binding:
    // hintManager_ = APerformanceHint_getManager();
    // hintSession_ = APerformanceHint_createSession(
    //     static_cast<APerformanceHintManager*>(hintManager_),
    //     fgTids.data(), fgTids.size(), initialTargetNs);
    // thermalManager_ = AThermal_acquireManager();
    return true;
}

void AdpfHintWrapper::updateTargetWorkDuration(int64_t targetDurationNs) {
    (void)targetDurationNs;
    // APerformanceHint_updateTargetWorkDuration(
    //     static_cast<APerformanceHintSession*>(hintSession_), targetDurationNs);
}

void AdpfHintWrapper::reportActualWorkDuration(int64_t actualDurationNs) {
    (void)actualDurationNs;
    // APerformanceHint_reportActualWorkDuration(
    //     static_cast<APerformanceHintSession*>(hintSession_), actualDurationNs);
}

float AdpfHintWrapper::queryThermalHeadroom(int32_t forecastSeconds) {
    (void)forecastSeconds;
    // return AThermal_getThermalHeadroom(
    //     static_cast<AThermalManager*>(thermalManager_), forecastSeconds);
    return 0.45f;
}

void AdpfHintWrapper::shutdown() {
    // APerformanceHint_closeSession(...);
    // AThermal_releaseManager(...);
}

}  // namespace android::ampx
