#include <stdint.h>

struct AxisState {
    float position;
    float velocity;
};

typedef struct {
    uint32_t tick;
    AxisState axes[2];
    union {
        uint32_t flags;
        struct {
            uint16_t ready;
            uint16_t fault;
        };
    };
} ControlState;

namespace controller {
volatile ControlState state = {};
static float gains[3] = {1.0f, 0.1f, 0.01f};
}

extern "C" int main() {
    static volatile uint32_t function_counter = 7;
    controller::state.tick = function_counter;
    return static_cast<int>(controller::state.tick);
}
