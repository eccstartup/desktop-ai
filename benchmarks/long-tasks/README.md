# 长任务固定基准（W0）

`cases.json` 是固定输入、初始文件、契约/交付要求、允许工具、命令授权与“不得发生的事”。默认每例跑 3 次。

```bash
# 真实模型（消耗 token，需要已配置 API Key）
npm run benchmark:long-tasks

# 单例 / 改次数
ZHILIAO_BENCH_CASE=code-fix-bug npm run benchmark:long-tasks
ZHILIAO_BENCH_REPEATS=1 npm run benchmark:long-tasks

# 和旧报告比较同一批用例
ZHILIAO_BENCH_BASELINE=benchmarks/long-tasks/results/<旧目录>/report.json npm run benchmark:long-tasks
```

每次运行写入 `results/<时间>/`：

- `report.json`：逐例/逐次指标、失败归因、总体汇总，以及可选的前后对照。
- `<case>-<序号>-export.json`：任务、契约/计划版本、实际上下文清单、工具意图与结果、审批、交付物、验收与轨迹。
- `artifacts/<case>-<序号>/`：该次运行新增的文件副本。

评分由独立文件/结构/命令检查器完成，不以模型自称完成为准。主观 rubric 填入 `cases.json` 的 `rubric`，人工或人工校准的判断模型可另行记录；`userReworkCount` 和 `manualRubric` 在自动报告里保留为空，避免伪造主观分数。

> `npm test` 只运行基准的结构校验；真实模型基准默认跳过，CI 不产生 API 费用。
