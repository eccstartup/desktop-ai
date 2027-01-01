import assert from 'node:assert/strict'
import test from 'node:test'
import {
  LANGUAGE_MODEL,
  MODEL_GROUPS,
  SUPPORTED_LANGUAGES,
  modelFileForLanguage,
  normalizeLanguage
} from '../server/models.mjs'

test('模型目录覆盖 70 多个语种，每个语种映射到唯一的 .tzf 文件', () => {
  assert.ok(SUPPORTED_LANGUAGES.length >= 70, `语种太少：${SUPPORTED_LANGUAGES.length}`)
  assert.equal(new Set(SUPPORTED_LANGUAGES).size, SUPPORTED_LANGUAGES.length)
  for (const language of SUPPORTED_LANGUAGES) {
    const file = LANGUAGE_MODEL.get(language)
    assert.ok(file.endsWith('.tzf'), `${language} 的模型文件不对：${file}`)
  }
  const files = new Set(MODEL_GROUPS.map((group) => group.file))
  assert.equal(files.size, MODEL_GROUPS.length, '模型分组文件重复')
})

test('常用语种映射到预期模型', () => {
  assert.equal(modelFileForLanguage('zh'), 'zh.tzf')
  assert.equal(modelFileForLanguage('zh-Hans'), 'zh.tzf')
  assert.equal(modelFileForLanguage('yue'), 'yue.tzf')
  assert.equal(modelFileForLanguage('en'), 'en-es-it-pt.tzf')
  assert.equal(modelFileForLanguage('en-US'), 'en-es-it-pt.tzf')
  assert.equal(modelFileForLanguage('ja'), 'ja.tzf')
  assert.equal(modelFileForLanguage('km'), 'en-km.tzf')
  assert.equal(modelFileForLanguage('ru'), 'en-ru-uk.tzf')
  assert.equal(modelFileForLanguage('fa'), 'fa.tzf')
  assert.equal(modelFileForLanguage('bn'), 'bn.tzf')
  // en-fa 分组只是英文/波斯文的双语模型；单独选择 fa 时优先用专用模型。
  assert.equal(modelFileForLanguage('de'), 'fr-de.tzf')
})

test('语种参数归一化，未知语种给出可理解的错误', () => {
  assert.equal(normalizeLanguage(undefined), 'auto')
  assert.equal(normalizeLanguage(''), 'auto')
  assert.equal(normalizeLanguage('AUTO'), 'auto')
  assert.equal(normalizeLanguage('zh_Hans'), 'zh')
  assert.equal(normalizeLanguage(' EN-us '), 'en')
  assert.throws(() => modelFileForLanguage('xx'), /暂不支持语种/)
  assert.throws(() => modelFileForLanguage('en,zh'), /暂不支持语种/)
})
