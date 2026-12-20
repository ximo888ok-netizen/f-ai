"""CPU only. Private framed stdin/stdout, immutable local weights, no API calls."""
import json, os, sys, pathlib, hashlib
root=pathlib.Path(sys.argv[1])
sys.path.insert(0,str(root/'lib'))
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer
for name,sha in [('model_int8.onnx','b9837c19ce154ff0726d398ee77abbc03a7faf0476c6f93016c84e531be7ebb5'),('tokenizer.json','48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26')]:
 if hashlib.sha256((root/name).read_bytes()).hexdigest()!=sha:raise RuntimeError('model checksum')
cfg=ort.SessionOptions()
cfg.intra_op_num_threads=1
cfg.inter_op_num_threads=1
cfg.enable_cpu_mem_arena=False
cfg.log_severity_level=4
session=ort.InferenceSession(str(root/'model_int8.onnx'),cfg,providers=['CPUExecutionProvider'])
tokenizer=Tokenizer.from_file(str(root/'tokenizer.json'))
tokenizer.enable_truncation(max_length=512)
tokenizer.enable_padding()
print('READY',flush=True)
for line in sys.stdin:
 try:
  texts=json.loads(line)
  if not isinstance(texts,list) or not 0<len(texts)<=8 or not all(isinstance(x,str) and 0<len(x)<=720 for x in texts):raise ValueError()
  batch=tokenizer.encode_batch(texts)
  tokens={name:np.array([getattr(x,attr) for x in batch],dtype=np.int64) for name,attr in [('input_ids','ids'),('attention_mask','attention_mask'),('token_type_ids','type_ids')]}
  result=session.run(None,{x.name:tokens[x.name] for x in session.get_inputs()})[0][:,0,:]
  result/=np.maximum(np.linalg.norm(result,axis=1,keepdims=True),1e-9)
  if result.shape!=(len(texts),512) or not np.isfinite(result).all():raise ValueError()
  print(json.dumps(result.round(6).astype(float).tolist(),allow_nan=False,separators=(',',':')),flush=True)
 except Exception:
  print('null',flush=True)
