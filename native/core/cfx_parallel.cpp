// ChimeraFX native — a small shared thread pool for row-parallel loops.
#include "cfx_parallel.h"

#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <deque>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>

namespace cfx {

namespace {

struct Job {
  const std::function<void(int, int)>* fn = nullptr;
  int rows = 0, band = 1, bands = 0;
  std::atomic<int> next{0};
  std::atomic<int> done{0};
  std::mutex m;
  std::condition_variable cv;

  // Takes bands until none are left; returns after finishing the last one it took.
  void work() {
    for (;;) {
      int b = next.fetch_add(1);
      if (b >= bands) return;
      int y0 = b * band, y1 = std::min(rows, y0 + band);
      (*fn)(y0, y1);
      if (done.fetch_add(1) + 1 == bands) {
        std::lock_guard<std::mutex> lk(m);
        cv.notify_all();
      }
    }
  }
};

class Pool {
 public:
  explicit Pool(int n) {
    for (int i = 0; i < n; i++) threads_.emplace_back([this] { loop(); });
  }
  ~Pool() {
    {
      std::lock_guard<std::mutex> lk(m_);
      stop_ = true;
    }
    cv_.notify_all();
    for (auto& t : threads_) t.join();
  }
  int size() const { return int(threads_.size()); }
  void post(const std::shared_ptr<Job>& job, int copies) {
    {
      std::lock_guard<std::mutex> lk(m_);
      for (int i = 0; i < copies; i++) queue_.push_back(job);
    }
    if (copies == 1) cv_.notify_one(); else cv_.notify_all();
  }

 private:
  void loop() {
    for (;;) {
      std::shared_ptr<Job> job;
      {
        std::unique_lock<std::mutex> lk(m_);
        cv_.wait(lk, [this] { return stop_ || !queue_.empty(); });
        if (stop_ && queue_.empty()) return;
        job = std::move(queue_.front());
        queue_.pop_front();
      }
      job->work();
    }
  }
  std::vector<std::thread> threads_;
  std::deque<std::shared_ptr<Job>> queue_;
  std::mutex m_;
  std::condition_variable cv_;
  bool stop_ = false;
};

std::atomic<int> g_override{0};

int autoThreads() {
  unsigned hw = std::thread::hardware_concurrency();
  return int(std::max(1u, std::min(hw ? hw : 1u, 16u)));
}

Pool& pool() {
  // Workers = threads - 1: the caller always works too.
  static Pool p(std::max(0, autoThreads() - 1));
  return p;
}

}  // namespace

int parallelThreads() {
  int o = g_override.load();
  return o > 0 ? std::min(o, pool().size() + 1) : pool().size() + 1;
}

void setParallelThreads(int n) { g_override.store(n < 0 ? 0 : n); }

void parallelRows(int rows, int minBand, const std::function<void(int, int)>& fn) {
  if (rows <= 0) return;
  int threads = parallelThreads();
  minBand = std::max(1, minBand);
  if (threads <= 1 || rows < 2 * minBand) { fn(0, rows); return; }
  // About four bands per thread, so uneven rows still balance.
  int band = std::max(minBand, (rows + threads * 4 - 1) / (threads * 4));
  auto job = std::make_shared<Job>();
  job->fn = &fn;
  job->rows = rows;
  job->band = band;
  job->bands = (rows + band - 1) / band;
  int helpers = std::min(threads - 1, job->bands - 1);
  if (helpers > 0) pool().post(job, helpers);
  job->work();
  std::unique_lock<std::mutex> lk(job->m);
  job->cv.wait(lk, [&] { return job->done.load() == job->bands; });
}

void parallelColumns(int rowLen, int rows, const std::function<void(int, int)>& fn) {
  if (rowLen <= 0) return;
  const int chunks = (rowLen + 15) / 16;
  const size_t perChunk = size_t(16) * size_t(rows > 0 ? rows : 1);
  const int minChunks = perChunk >= 32768 ? 1 : int(32768 / perChunk);
  parallelRows(chunks, minChunks, [&](int c0, int c1) { fn(c0 * 16, std::min(rowLen, c1 * 16)); });
}

}  // namespace cfx
