# 选择模型的思考强度

在聊天输入框下方选好模型，点「推理」选择下一条消息的设置。每个模型分别记住上次的选择。「默认」让服务决定强度。切换模型、刷新或重新打开应用不会覆盖已保存的选择。继续一条未完成的回复会沿用该回复原来的设置。

应用向模型发请求时不设置总输出上限（`max_tokens`），普通聊天、测试对话和辅助功能都使用服务端的默认值。选择思考预算只会调整推理部分，整轮输出仍受模型和服务端限制。

## NVIDIA NIM

下表覆盖 2026 年 12 月 6 日网页目录中的 16 个聊天模型。托管接口的参数与本机自行部署同名权重时可以不同。

| 模型 | 可选设置 |
| --- | --- |
| [GLM 5.3 Flash](https://docs.nvidia.com/nim/large-language-models/2.1.4/get-started/advanced/get-started-glm-5.3-flash)、[Kimi K3.1 Pro](https://build.nvidia.com/moonshotai/kimi-k3_1-pro/apireference) | 低、高、最高。两者都保留服务默认选项。 |
| [Inkling 2 Small](https://build.nvidia.com/thinkingmachines/inkling-2-small/apireference)、[MiniMax M3.1 Flash](https://docs.dynamo.nvidia.com/dynamo/dev/recipes/minimax-m3-1) | 低、中、高、很高、最高。Inkling 使用请求顶层的 `reasoning_effort`，MiniMax 通过聊天模板接收档位。 |
| [Step 5 Preview](https://platform.stepfun.com/cookbook/step-5-reasoning) | 低、中、高。模型持续开启思考，通过[官方模板](https://huggingface.co/stepfun-ai/Step-5-Preview/blob/main/chat_template.jinja)传入档位。 |
| [Nemotron 3 Ultra](https://build.nvidia.com/nvidia/nemotron-3-ultra-550b-a55b/apireference) | 关闭、中、高。 |
| [Nemotron 3.5 Super VL](https://build.nvidia.com/nvidia/nemotron-3.5-super-vl-120b-a12b/apireference) | 关闭、低、高。 |
| [Mistral Large 4](https://docs.nvidia.com/nim/large-language-models/2.1.4/get-started/advanced/get-started-mistral-large-4) | 低、中、高。模型持续开启思考。托管端点拒绝 `none` 并返回 HTTP 400，省略强度字段也会产生思考内容。 |
| [Nemotron 3.5 Lightning](https://build.nvidia.com/nvidia/nemotron-3.5-lightning-30b-a3b/apireference)、[Nemotron 3 Nano Omni Reasoning](https://build.nvidia.com/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning/apireference) | 关闭、开启、自定义思考预算或不限预算。选「推理 · 预算」可输入 0 至 32768 个 token。不限预算使用接口约定的 `-1`，模型的总输出上限仍然有效。 |
| [Nemotron 3.5 Bolt](https://build.nvidia.com/nvidia/nemotron-3.5-bolt-e4b/apireference)、[Laguna XS 2.1](https://huggingface.co/poolside/Laguna-XS-2.1) | 开启、关闭。 |
| StarCoder2 15B、Gemma 3 4B / 12B、Cosmos Reason2 8B | 当前未确认 NVIDIA 托管接口提供可请求的强度档位，界面显示「推理 · 默认」。 |

## DeepSeek、魔搭和自定义接口

DeepSeek 官方的 Flash 和 V4 Pro 都提供关闭、低、高、最高。客户端调用 Messages 接口时，分别通过 `thinking.type` 和 `output_config.effort` 传入开关和档位。[DeepSeek 思考模式说明](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)

魔搭的 [DeepSeek V4.1 Flash](https://modelscope.cn/models/deepseek-ai/DeepSeek-V4.1-Flash) 及 1017 快照还提供 1 至 100 的数值强度，使用[推理框架的数值参数](https://github.com/vllm-project/recipes/blob/main/models/deepseek-ai/DeepSeek-V4.1-Flash.yaml)。这个数字表示思考强度，单位不是 token。界面也按不同模型的模板提供选项，例如 [Qwen 3.8](https://modelscope.cn/models/Qwen/Qwen3.8-27B)、[Qwen 4](https://modelscope.cn/models/Qwen/Qwen4-35B-A3B)、[Nex N2.5](https://modelscope.cn/models/nex-agi/Nex-N2.5-Pro) 和 [GLM 5.2](https://modelscope.cn/models/ZhipuAI/GLM-5.2)。第三方托管服务是否执行某个模板参数，取决于它部署的版本。

自定义 OpenAI 兼容接口可以在模型目录中声明 `effort.supported_levels` 或 `supported_reasoning_efforts`。刷新目录后，相应模型会显示服务声明的档位，并在聊天请求中发送选定的 `reasoning_effort`。同名模型在不同自定义接口上的设置分别保存。没有声明且没有适配的接口继续使用服务默认参数。

提高强度或预算可能延长等待时间，也可能消耗更多额度。档位不会改变模型是否在线，也不会绕过上游的排队、速率或输出限制。
