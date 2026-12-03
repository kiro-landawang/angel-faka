"use client"

// 按需引入：全量 `import * as echarts from 'echarts'` 会把 ~300KB 打进后台首页
// First Load JS（实测 /admin 474kB）。core + 按需注册后只含柱/线/网格/提示/SVG 渲染。
import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { BarChart, LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';

echarts.use([BarChart, LineChart, GridComponent, TooltipComponent, SVGRenderer]);

interface RevenueChartProps {
  data: { date: string; amount: number }[]
}

export function RevenueChart({ data }: RevenueChartProps) {
  const option = {
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'axis',
      axisPointer: {
        type: 'shadow'
      },
      backgroundColor: 'rgba(18, 18, 20, 0.95)',
      borderColor: 'rgba(34, 211, 238, 0.25)',
      textStyle: {
        color: '#ececee'
      }
    },
    grid: {
      top: '10%',
      left: '3%',
      right: '4%',
      bottom: '3%',
      containLabel: true
    },
    xAxis: {
      type: 'category',
      data: data.map(item => item.date),
      axisTick: {
        alignWithLabel: true
      },
      axisLine: {
        lineStyle: {
          color: 'rgba(255, 255, 255, 0.12)'
        }
      },
      axisLabel: {
        color: '#8f8f96',
        fontSize: 10
      }
    },
    yAxis: {
      type: 'value',
      splitLine: {
        lineStyle: {
          color: 'rgba(255, 255, 255, 0.06)',
          type: 'dashed'
        }
      },
      axisLabel: {
        color: '#8f8f96',
        fontSize: 10
      }
    },
    series: [
      {
        name: '收入 (¥)',
        type: 'bar',
        barWidth: '40%',
        data: data.map(item => item.amount),
        itemStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(34, 211, 238, 0.85)' },
            { offset: 1, color: 'rgba(34, 211, 238, 0.25)' }
          ]),
          borderRadius: [4, 4, 0, 0]
        },
        emphasis: {
          itemStyle: {
            color: 'rgba(34, 211, 238, 1)'
          }
        }
      },
      {
        name: '趋势',
        type: 'line',
        smooth: true,
        showSymbol: false,
        data: data.map(item => item.amount),
        lineStyle: {
          color: '#22d3ee',
          width: 2
        },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(34, 211, 238, 0.10)' },
            { offset: 1, color: 'transparent' }
          ])
        }
      }
    ]
  };

  return (
    <div className="w-full h-[250px]">
      <ReactEChartsCore
        echarts={echarts}
        option={option}
        style={{ height: '100%', width: '100%' }}
        opts={{ renderer: 'svg' }}
      />
    </div>
  );
}
