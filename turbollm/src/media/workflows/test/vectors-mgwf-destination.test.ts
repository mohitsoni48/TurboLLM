// mgwf_destination over the planned domain/destination.ts: <install>/models/<folder kind>/<name> for a ComfyUI on
// this computer (loopback, its host name ignoring case, any own interface address), else the manual route.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { loadMgwfVectors, mgwfCaseCriteria, mgwfVectorTestName } from './test-support/mgwf-spec'

interface ModelFile {
  name: string
  folderKind: string
}

interface DestinationRequest {
  comfyAddress: string
  hostName: string
  ownAddresses: string[]
  gateCustomNodes: string | null
  installLocation: string | null
  file: ModelFile
}

type Destination = { route: 'download'; destination: string } | { route: 'manual'; reason: string }

type ModelDestination = (request: DestinationRequest) => Destination

type IsOnThisComputer = (address: string, hostName: string, ownAddresses: string[]) => boolean

interface VectorRequest {
  comfy_address: string
  host_name: string
  own_addresses: string[]
  gate_custom_nodes: string | null
  install_location: string | null
  file: { name: string; folder_kind: string }
}

const vectors = loadMgwfVectors<VectorRequest, Destination>('mgwf_destination')

function requestOf(input: VectorRequest): DestinationRequest {
  return {
    comfyAddress: input.comfy_address,
    hostName: input.host_name,
    ownAddresses: input.own_addresses,
    gateCustomNodes: input.gate_custom_nodes,
    installLocation: input.install_location,
    file: { name: input.file.name, folderKind: input.file.folder_kind },
  }
}

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const modelDestination = await seamFunction<ModelDestination>('media/workflows/domain/destination.ts', 'modelDestination', mgwfCaseCriteria(vectors, entry))
    assert.deepEqual(modelDestination(requestOf(entry.input)), entry.expect)
  })
}

test('MGWF-C-028.3 SF-32 an address written as this computer\'s host name is on this computer whatever the letter case of either', async () => {
  const isOnThisComputer = await seamFunction<IsOnThisComputer>('media/workflows/domain/destination.ts', 'isOnThisComputer', 'MGWF-C-028.3')
  assert.equal(isOnThisComputer('http://studio-desk:8188', 'Studio-Desk', []), true, 'the host name as the OS reports it, in mixed case')
  assert.equal(isOnThisComputer('http://STUDIO-DESK:8188', 'studio-desk', []), true, 'the address in upper case')
  assert.equal(isOnThisComputer('http://render-box:8188', 'Studio-Desk', []), false, 'another host name')
})
