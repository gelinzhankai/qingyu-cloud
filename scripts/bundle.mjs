import { build } from 'esbuild'
import { readdir, readFile, writeFile, mkdir, copyFile, stat } from 'node:fs/promises'
import { join, resolve, relative, posix, sep } from 'node:path'
import { gzipSync, brotliCompressSync, constants } from 'node:zlib'

const pages = {
  home: ['index.js','style.css'],
  account: ['index.js','account.css'],
  ops: ['ops.js','ops.css']
}
const slash = pathname => pathname.split(sep).join('/')
const allowedAsset = /^(?:aurora-(?:720|1080|2160)\.mp4|(?:mist(?:-720)?|aurora(?:-720)?|devices(?:-800)?|hypersky)\.webp|cobalt\.png|glyphs\.svg|(?:LobeHub|SimpleIcons|Lucide)-LICENSE\.txt)$/
const textFile = /\.(?:svg|css|js|html|txt)$/

async function precompress(path) {
  const data=await readFile(path)
  const gzip=gzipSync(data,{level:9})
  const br=brotliCompressSync(data,{params:{
    [constants.BROTLI_PARAM_QUALITY]: 10, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT
  }})
  await Promise.all([writeFile(path+'.br',br),writeFile(path+'.gz',gzip)])
}

export async function bundle(destination) {
  const out=resolve(destination)
  await mkdir(out,{recursive:true})
  if ((await readdir(out)).length) throw new Error('请使用空目录构建，以免混入旧资源')
  await mkdir(join(out,'assets'))
  for (const file of await readdir('web/assets',{withFileTypes:true})) {
    if (!file.isFile() || !allowedAsset.test(file.name)) throw new Error('未列入发布清单的资源 '+file.name)
    await copyFile(join('web/assets',file.name),join(out,'assets',file.name))
  }

  const outputs={}
  const imports={}
  for (const [page,names] of Object.entries(pages)) {
    // Isolated builds keep the portal's icon collection off the first screen.
    const result=await build({
      entryPoints:names.map(name=>'web/'+page+'/'+name),
      outdir:join(out,page), bundle:true, splitting:true, format:'esm', platform:'browser',
      entryNames:'[name]-[hash]', chunkNames:'[name]-[hash]', external:['/assets/*'],
      metafile:true, minify:true, target:['chrome104','safari16','firefox104'],charset:'utf8',
      legalComments:'inline', logLevel:'silent'
    })
    if(result.warnings.length) throw new Error(result.warnings.map(w=>w.text).join('\n'))
    const pathURL = key => '/'+slash(relative(out,resolve(key)))
    for (const [key,item] of Object.entries(result.metafile.outputs)) {
      const url=pathURL(key)
      if (item.entryPoint) outputs[slash(item.entryPoint)]=url
      imports[url]=item.imports.filter(d=>!d.external && d.kind==='import-statement').map(d=>pathURL(d.path))
    }
  }
  const entryFiles={}
  for (const [page,names] of Object.entries(pages)) {
    let html=await readFile('web/'+page+'/index.html','utf8')
    entryFiles[page]=names.map(name=>{
      const output=outputs['web/'+page+'/'+name]
      const ref=page==='home'?'/home/'+name:'./'+name
      if(!output || !html.includes('"'+ref+'"')) throw new Error('缺少入口 '+ref)
      html=html.replaceAll('"'+ref+'"','"'+output+'"')
      return output
    })
    const modules=new Set()
    function follow(script){
      for (const chunk of (imports[script] || [])) {
        if (modules.has(chunk)) continue
        modules.add(chunk)
        follow(chunk)
      }
    }
    follow(entryFiles[page][0])
    const hints=[...modules].map(m=>'<link rel="modulepreload" href="'+m+'">').join('\n')
    html=html.replace('</head>',hints+'\n</head>')
    entryFiles[page].push(...modules)
    const file=page==='home'?'index.html':posix.join(page,'index.html')
    await writeFile(join(out,file),html)
    entryFiles[page].push(file)
  }
  const files=await readdir(out,{recursive:true})
  for (const f of files) if(textFile.test(f))await precompress(join(out,f))
  const size=async (f,compression='.gz')=>(await stat(join(out,f+(textFile.test(f)?compression:'')))).size
  const total=async (list,compression)=> (await Promise.all(list.map(f=>size(f,compression)))).reduce((sum,n)=>sum+n,0)
  const summary={}
  for (const [page,entries] of Object.entries(entryFiles)){
    const initial=entries.concat('assets/cobalt.png')
    if(page==='home')initial.push('assets/mist.webp','assets/hypersky.webp','assets/glyphs.svg')
    summary[page]={jsGzip:await total(entries.filter(f=>f.endsWith('.js'))),compressed:await total(initial),brotli:await total(initial,'.br')}
  }
  return summary
}
