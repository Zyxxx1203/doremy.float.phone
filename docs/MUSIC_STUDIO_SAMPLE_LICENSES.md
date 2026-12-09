# 音乐工作室采样音源说明

钢琴、原声吉他和小提琴使用按需加载的真实录音采样；每种乐器只加载一组稀疏音高，其他音高通过播放速率移调。采样由浏览器缓存，不会在首次打开音乐工作室时一次性下载全部音源。

- 采样来源： [tonejs-instruments](https://github.com/nbrosowsky/tonejs-instruments)
- 采样集合作者：Nicholaus P. Brosowsky
- 采样集合许可证：Creative Commons Attribution 3.0 (CC BY 3.0)，[许可证文本](https://creativecommons.org/licenses/by/3.0/)
- 原始录音来源记录：钢琴、小提琴为 Versilian Studios / VSCO 2；原声吉他为 University of Iowa。具体来源见上游仓库的 `sample-source-info.txt`。

归属声明：本项目使用 tonejs-instruments 项目整理的钢琴、原声吉他和小提琴采样。该项目注明采样以 CC BY 3.0 发布；原始录音来源按其 `sample-source-info.txt` 所列。

架子鼓和合成器目前仍使用 Web Audio 程序合成，不属于真实录音采样。若采样网络请求失败，钢琴、吉他和小提琴会自动退回原有合成音色，避免无声。
