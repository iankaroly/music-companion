#!/usr/bin/env python3
"""Derived model files for the strip reader (docs/strip-reader.md), written next to their sources in <from>/out/.
   python3 tools/strip-reader-models.py [--from ~/data/omr-scout]      needs: pip install onnx numpy

 finder_dyn.onnx       the staff finder with a free picture height (the app runs it in bands of 128 rows + 96 of context:
                       bit-for-bit the same marks, a third of the memory; analysis/strip-image.js inBands)
 *_h.onnx              float32 weights stored as float16 and cast back at load (half the size, same arithmetic)
 *_q8.onnx             float32 weights of two or more dims stored as int8 with a scale per output channel (DequantizeLinear)
"""
import sys, os
import numpy as np, onnx
from onnx import numpy_helper, TensorProto, helper

here = os.path.expanduser(sys.argv[sys.argv.index('--from') + 1] if '--from' in sys.argv else '~/data/omr-scout')
out = os.path.join(here, 'out')

def half(m, minel=64):
    g = m.graph; keep, casts = [], []
    for t in g.initializer:
        if t.data_type == TensorProto.FLOAT and int(np.prod(t.dims)) >= minel:
            keep.append(numpy_helper.from_array(numpy_helper.to_array(t).astype(np.float16), t.name + '__f16'))
            casts.append(helper.make_node('Cast', [t.name + '__f16'], [t.name], to=TensorProto.FLOAT, name='cast_' + t.name.replace('/', '_')))
        else:
            keep.append(t)
    del g.initializer[:]; g.initializer.extend(keep)
    nodes = list(g.node); del g.node[:]; g.node.extend(casts + nodes)
    return m

def q8(m, minel=256):
    g = m.graph; keep, pre = [], []
    for t in g.initializer:
        if t.data_type == TensorProto.FLOAT and len(t.dims) >= 2 and int(np.prod(t.dims)) >= minel:
            flat = numpy_helper.to_array(t).astype(np.float32).reshape(t.dims[0], -1)
            sc = np.maximum(np.abs(flat).max(1) / 127.0, 1e-12).astype(np.float32)
            q = np.clip(np.round(flat / sc[:, None]), -127, 127).astype(np.int8).reshape(tuple(t.dims))
            keep += [numpy_helper.from_array(q, t.name + '__q'), numpy_helper.from_array(sc, t.name + '__s')]
            pre.append(helper.make_node('DequantizeLinear', [t.name + '__q', t.name + '__s'], [t.name], axis=0, name='dq_' + t.name.replace('/', '_')))
        else:
            keep.append(t)
    del g.initializer[:]; g.initializer.extend(keep)
    nodes = list(g.node); del g.node[:]; g.node.extend(pre + nodes)
    return m

def save(m, name):
    p = os.path.join(out, name); onnx.save(m, p)
    print(f'{os.path.getsize(p) / 1e6:6.2f} MB  {name}')

def free_height():
    m = onnx.load(os.path.join(out, 'finder.onnx'))
    for t in list(m.graph.input) + list(m.graph.output):
        d = t.type.tensor_type.shape.dim; d[2].dim_param = 'h'; d[3].dim_param = 'w'
    del m.graph.value_info[:]
    return m

save(free_height(), 'finder_dyn.onnx')
save(half(free_height()), 'finder_dyn_h.onnx')
save(q8(free_height()), 'finder_dyn_q8.onnx')
save(half(onnx.load(os.path.join(out, 'reader_int8.onnx'))), 'reader_int8_h.onnx')
save(q8(onnx.load(os.path.join(out, 'reader_int8.onnx'))), 'reader_int8_q8.onnx')
