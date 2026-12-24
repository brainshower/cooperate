#include <CoreGraphics/CoreGraphics.h>
#include <math.h>
#include <node_api.h>

static napi_value move_cursor(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  double x, y;
  bool moved = napi_get_cb_info(env, info, &argc, args, NULL, NULL) == napi_ok &&
    argc == 2 &&
    napi_get_value_double(env, args[0], &x) == napi_ok &&
    napi_get_value_double(env, args[1], &y) == napi_ok &&
    isfinite(x) && isfinite(y) &&
    CGWarpMouseCursorPosition(CGPointMake(x, y)) == kCGErrorSuccess;

  // Keep physical mouse input responsive during a series of cursor moves.
  if (moved) CGAssociateMouseAndMouseCursorPosition(true);

  napi_value result;
  return napi_get_boolean(env, moved, &result) == napi_ok ? result : NULL;
}

NAPI_MODULE_INIT() {
  napi_value move;
  return napi_create_function(env, "moveCursor", NAPI_AUTO_LENGTH, move_cursor, NULL, &move)
    == napi_ok ? move : NULL;
}
