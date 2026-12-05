// ChimeraFX native — splitting row ranges over worker threads.
#pragma once

#include <cstddef>
#include <functional>

namespace cfx {

/**
 * Runs fn(y0, y1) over [0, rows) in bands of at least `minBand` rows, on a shared pool of
 * worker threads plus the calling thread, and returns when every band is done. Safe to
 * call from several threads at once (After Effects renders frames in parallel). Results
 * must not depend on the banding: every pixel is computed independently.
 */
void parallelRows(int rows, int minBand, const std::function<void(int, int)>& fn);

/**
 * Runs fn(i0, i1) over the element range [0, rowLen) of a buffer `rows` rows high, in bands of
 * whole 16-element chunks (64 bytes of floats), for passes that run down the columns: every
 * column is processed by one band, top to bottom, so the result can't depend on the banding.
 */
void parallelColumns(int rowLen, int rows, const std::function<void(int, int)>& fn);

/** A minimum band height for parallelRows that gives every band about 32K elements of work. */
inline int rowsPerBand(size_t rowLen) {
  const size_t work = 32768;
  return rowLen >= work ? 1 : int(work / (rowLen ? rowLen : 1));
}

/** Number of threads parallelRows uses (pool + caller). */
int parallelThreads();

/** Turns threading off (1) or back on (0 = automatic). For tests and timing. */
void setParallelThreads(int n);

}  // namespace cfx
