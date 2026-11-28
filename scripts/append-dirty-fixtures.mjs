// 一次性补数据：往 parseFixtures.json 追加 10 条「脏数据 / OCR 噪声」用例
import { readFileSync, writeFileSync } from 'node:fs'

const P = 'src/shared/parse/parseFixtures.json'
const data = JSON.parse(readFileSync(P, 'utf8'))

const dirty = [
  {
    name: '脏01 装饰符号：方括号包类型词 + 星号当分隔',
    input: '【收】130珍珠*20个*28万',
    expect: {
      side: 'buy', itemName: '130珍珠', nameKnown: true, quantity: 20,
      amount: 280000, priceBasis: 'unknown', missing: ['priceBasis'], confirmable: false
    }
  },
  {
    name: '脏02 错别字：收→牧（类型词没命中就报缺，绝不猜）',
    input: '牧 130珍珠 20个 28万',
    expect: {
      side: null, nameKnown: false, quantity: 20,
      amount: 280000, priceBasis: 'unknown', missing: ['side', 'priceBasis'], confirmable: false
    }
  },
  {
    name: '脏03 数字字母混淆：1OO珍珠 / 2O个',
    input: '收 1OO珍珠 2O个 28万',
    expect: {
      side: 'buy', nameKnown: false, quantity: null,
      amount: 280000, priceBasis: 'unknown', missing: ['quantity', 'priceBasis'], confirmable: false
    }
  },
  {
    name: '脏04 全角数字 + 成串空格',
    input: '收    １３０珍珠   ２０个   ２８万',
    expect: {
      side: 'buy', itemName: '130珍珠', nameKnown: true, quantity: 20,
      amount: 280000, priceBasis: 'unknown', missing: ['priceBasis'], confirmable: false
    }
  },
  {
    name: '脏05 全角括号包类型词 + 冒号写成本费率',
    input: '（卖）3个 高级金柳露 45万 整单 成本:40万 手续费:2%',
    expect: {
      side: 'sell', itemName: '高级金柳露', nameKnown: true, quantity: 3,
      amount: 450000, priceBasis: 'package', totalPrice: 450000, unitPrice: 150000,
      cost: 400000, feeRate: 0.02, missing: [], confirmable: true
    }
  },
  {
    name: '脏06 全连写、一个字都不隔',
    input: '收130珍珠20个28万单价',
    expect: {
      side: 'buy', itemName: '130珍珠', nameKnown: true, quantity: 20,
      amount: 280000, priceBasis: 'unit', unitPrice: 280000, totalPrice: 5600000,
      missing: [], confirmable: true
    }
  },
  {
    name: '脏07 数字和单位被空格拆开',
    input: '收 130珍珠 20 个 28 万',
    expect: {
      side: 'buy', itemName: '130珍珠', nameKnown: true, quantity: 20,
      amount: 280000, priceBasis: 'unknown', missing: ['priceBasis'], confirmable: false
    }
  },
  {
    name: '脏08 句末中文句号干扰',
    input: '收 130珍珠 20个 28万 单价。',
    expect: {
      side: 'buy', itemName: '130珍珠', nameKnown: true, quantity: 20,
      amount: 280000, priceBasis: 'unit', unitPrice: 280000, totalPrice: 5600000,
      missing: [], confirmable: true
    }
  },
  {
    name: '脏09 口语噪音词「大概」',
    input: '收 130珍珠 20个 28万 大概',
    expect: {
      side: 'buy', itemName: '130珍珠', nameKnown: true, quantity: 20,
      amount: 280000, priceBasis: 'unknown', missing: ['priceBasis'], confirmable: false
    }
  },
  {
    name: '脏10 竖线分隔 + 尾部备注',
    input: '收 130珍珠 20个 28万 单价 | 备注',
    expect: {
      side: 'buy', itemName: '130珍珠', nameKnown: true, quantity: 20,
      amount: 280000, priceBasis: 'unit', unitPrice: 280000, totalPrice: 5600000,
      missing: [], confirmable: true
    }
  }
]

// 幂等：先删掉同名前缀的旧条目，再追加
data.cases = data.cases.filter((c) => !String(c.name).startsWith('脏'))
data.cases.push(...dirty)

writeFileSync(P, JSON.stringify(data, null, 2) + '\n', 'utf8')
console.log(`ok: 共 ${data.cases.length} 条用例（新增脏数据 ${dirty.length} 条）`)
