/** 未识别品名的小红标：点了能展开说明，不遮挡输入 */
export default function UnrecognizedBadge({ candidates }: { candidates: string[] }) {
  return (
    <span className="qe-badge" title="本地词典里没有这个名字，原文入账前要你确认">
      未识别
      {candidates.length > 0 ? (
        <span className="qe-badge-tip">
          猜你可能要的是：{candidates.slice(0, 3).join(' / ')}
        </span>
      ) : null}
    </span>
  )
}
